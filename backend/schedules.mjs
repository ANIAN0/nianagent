import { createHash, randomUUID } from "node:crypto"
import { operationError, publicFailure } from "./operation-issue.mjs"
import { requestContext, withRequestContext } from "./request-context.mjs"
import {
  prepareScheduleTiming,
  scheduleNext,
  scheduleOccurrence,
} from "./schedule-time.mjs"
import {
  inFlightScheduleRun,
  savedScheduleRun,
  savedScheduleTask,
  ScheduleStore,
} from "./schedule-store.mjs"

const maxActiveRuns = 2
const clockCheckMs = 30_000
const retryMs = 5_000
const iso = (time) => new Date(time).toISOString()
const nextIso = (time) => (time === null ? null : iso(time))
const scheduleError = (code, summary, recovery = "reload") =>
  operationError(`schedule_${code}`, summary, recovery)

function taskFor(data, id, revision) {
  const task = data.tasks.find((item) => item.id === id)
  if (!task) throw scheduleError("not_found", "该定时任务已移除。")
  if (revision !== undefined && revision !== task.revision)
    throw scheduleError("conflict", "任务已更新，请重新读取后再操作。")
  return task
}

function defOf(task) {
  const {
    name,
    prompt,
    workspaceId,
    connectionId,
    modelId,
    thinking,
    permissionMode,
    timing,
  } = task
  return {
    name,
    prompt,
    workspaceId,
    connectionId,
    modelId,
    thinking,
    permissionMode,
    timing,
  }
}

function page(items, limit, cursor) {
  const size = Math.min(limit ?? 30, 100)
  const index = cursor ? items.findIndex((item) => item.id === cursor) : -1
  if (cursor && index < 0)
    throw scheduleError("cursor", "列表已变化，请从第一页重新读取。")
  const start = index + 1
  const selected = items.slice(start, start + size)
  return {
    items: selected,
    nextCursor:
      start + selected.length < items.length ? selected.at(-1).id : null,
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])])
    )
  return value
}

function requireLocal() {
  if (requestContext().source !== "local")
    throw scheduleError("forbidden", "请在 Moon 桌面管理定时任务。", "none")
}

export class ScheduleService {
  constructor(directory, ports) {
    this.store = new ScheduleStore(directory)
    this.ports = ports
    this.epoch = randomUUID()
    this.jobs = new Map()
    this.started = false
    this.closed = false
    this.frozen = false
    this.catchupBefore = 0
  }

  preview(timing) {
    requireLocal()
    const now = Date.now()
    const rule = prepareScheduleTiming(timing, now)
    return {
      nextRunAt: iso(scheduleNext(rule, now)),
      timeZone: rule.timing.timeZone,
    }
  }

  projectRun(run) {
    const result = {
      ...savedScheduleRun(run),
      ...this.jobs.get(run.id)?.progress,
    }
    if (
      inFlightScheduleRun(run) &&
      run.sessionId &&
      this.ports.pending(run.sessionId)
    ) {
      result.status = "waiting"
      result.sessionAvailable = true
    }
    return result
  }

  projectTask(task, runs) {
    const latest =
      runs.find((run) => run.taskId === task.id && inFlightScheduleRun(run)) ??
      runs.findLast((run) => run.taskId === task.id)
    return {
      ...savedScheduleTask(task),
      lastRunStatus: latest ? this.projectRun(latest).status : null,
    }
  }

  async list(state, query, limit, cursor) {
    requireLocal()
    const data = await this.store.read()
    const search = query?.trim().toLocaleLowerCase()
    const filtered = data.tasks.filter(
      (item) =>
        (!state || item.state === state) &&
        (!search || item.name.toLocaleLowerCase().includes(search))
    )
    const paged = page(filtered.reverse(), limit, cursor)
    return {
      ...paged,
      items: paged.items.map((item) => {
        const {
          prompt: _prompt,
          connectionId: _connectionId,
          modelId: _modelId,
          thinking: _thinking,
          permissionMode: _permissionMode,
          ...summary
        } = this.projectTask(item, data.runs)
        return summary
      }),
      ...(this.issue && { runtimeIssue: this.issue }),
    }
  }

  async get(id) {
    requireLocal()
    const data = await this.store.read()
    return this.projectTask(taskFor(data, id), data.runs)
  }

  async runs(id, limit, cursor) {
    requireLocal()
    const data = await this.store.read()
    taskFor(data, id)
    const paged = page(
      data.runs.filter((item) => item.taskId === id).reverse(),
      limit,
      cursor
    )
    return { ...paged, items: paged.items.map((run) => this.projectRun(run)) }
  }

  async receipt(operation, requestId) {
    requireLocal()
    const data = await this.store.read()
    return (
      data.receipts.find(
        (item) =>
          item.receipt.operation === operation &&
          item.receipt.requestId === requestId
      )?.receipt ?? { state: "unknown", operation, requestId }
    )
  }

  async write(operation, requestId, parameters, signal, mutate) {
    requireLocal()
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(canonical(parameters)))
      .digest("hex")
    let receipt
    try {
      receipt = await this.store.change(async (data, now) => {
        const previous = data.receipts.find(
          (item) =>
            item.receipt.operation === operation &&
            item.receipt.requestId === requestId
        )
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            throw scheduleError(
              "request_conflict",
              "该请求标识已用于不同参数，请重新发起操作。",
              "none"
            )
          return { changed: false, result: previous.receipt }
        }
        if (this.closed || this.frozen)
          throw scheduleError(
            "maintenance",
            "Moon 正在维护或退出，请稍后操作。",
            "retry"
          )
        let result
        try {
          result = {
            state: "committed",
            operation,
            requestId,
            result: await mutate(data, now),
          }
        } catch (error) {
          if (error?.name !== "MoonOperationError") throw error
          result = {
            state: "rejected",
            operation,
            requestId,
            issue: error.issue,
          }
        }
        data.receipts.push({ fingerprint, savedAt: now, receipt: result })
        return { changed: true, result }
      }, signal)
    } finally {
      // Also re-read after an uncertain transaction acknowledgement.
      this.wake()
    }
    if (receipt.state === "rejected")
      throw Object.assign(new Error(receipt.issue.summary), {
        name: "MoonOperationError",
        issue: receipt.issue,
      })
    return receipt.result
  }

  async definition(input, signal) {
    const name = input.name.trim()
    if (!name || !input.prompt.trim())
      throw scheduleError(
        "invalid_definition",
        "请填写任务名称和执行指令。",
        "none"
      )
    await this.ports.validate(input, signal)
    return { ...input, name }
  }

  create(requestId, definition, state, signal) {
    return this.write(
      "scheduleCreate",
      requestId,
      { definition, state },
      signal,
      async (data, now) => {
        const rule = prepareScheduleTiming(definition.timing, now)
        const config = await this.definition(definition, signal)
        const task = {
          id: randomUUID(),
          revision: 1,
          ...config,
          ...rule,
          state,
          nextRunAt:
            state === "active" ? nextIso(scheduleNext(rule, now)) : null,
          createdAt: iso(now),
          updatedAt: iso(now),
        }
        data.tasks.push(task)
        return this.projectTask(task, data.runs)
      }
    )
  }

  update(id, expectedRevision, requestId, patch, signal) {
    return this.write(
      "scheduleUpdate",
      requestId,
      { id, expectedRevision, patch },
      signal,
      async (data, now) => {
        const previous = taskFor(data, id, expectedRevision)
        const rule = patch.timing
          ? prepareScheduleTiming(patch.timing, now, previous)
          : previous
        const definition = await this.definition(
          { ...defOf(previous), ...patch, timing: rule.timing },
          signal
        )
        const current = {
          ...previous,
          ...definition,
          revision: previous.revision + 1,
          updatedAt: iso(now),
        }
        if (rule !== previous) {
          current.anchor = rule.anchor
          current.targetAt = rule.targetAt
          if (current.state === "ended") current.state = "paused"
          current.nextRunAt =
            current.state === "active" ? nextIso(scheduleNext(rule, now)) : null
        }
        data.tasks[data.tasks.indexOf(previous)] = current
        return this.projectTask(current, data.runs)
      }
    )
  }

  setPaused(id, expectedRevision, requestId, paused, signal) {
    return this.write(
      "scheduleSetPaused",
      requestId,
      { id, expectedRevision, paused },
      signal,
      (data, now) => {
        const task = taskFor(data, id, expectedRevision)
        const state = paused ? "paused" : "active"
        if (task.state === state || (paused && task.state === "ended"))
          return this.projectTask(task, data.runs)
        const next = paused ? null : scheduleNext(task, now)
        if (!paused && next === null)
          throw scheduleError(
            "no_future_time",
            "请先将任务的运行时间改为未来时间。",
            "none"
          )
        Object.assign(task, {
          state,
          nextRunAt: nextIso(next),
          revision: task.revision + 1,
          updatedAt: iso(now),
        })
        return this.projectTask(task, data.runs)
      }
    )
  }

  remove(id, expectedRevision, requestId, signal) {
    return this.write(
      "scheduleRemove",
      requestId,
      { id, expectedRevision },
      signal,
      (data) => {
        const task = taskFor(data, id, expectedRevision)
        if (
          data.runs.some((run) => run.taskId === id && inFlightScheduleRun(run))
        )
          throw scheduleError(
            "busy",
            "请先等待本轮结束，或打开会话停止本轮。",
            "retry"
          )
        data.tasks.splice(data.tasks.indexOf(task), 1)
        data.runs = data.runs.filter((run) => run.taskId !== id)
        return { id, removed: true }
      }
    )
  }

  claim(task, trigger, scheduledAt, now, skipped = false) {
    const run = {
      id: randomUUID(),
      taskId: task.id,
      taskRevision: task.revision,
      trigger,
      scheduledAt,
      startedAt: iso(now),
      finishedAt: null,
      status: "preparing",
    }
    if (skipped) return { ...run, status: "skipped", finishedAt: iso(now) }
    return {
      ...run,
      definition: defOf(task),
      epoch: this.epoch,
      sessionId: randomUUID(),
      clientRequestId: randomUUID(),
    }
  }

  ensureOwner() {
    if (!this.ownershipReady || this.closed || this.frozen)
      throw scheduleError(
        "host_unavailable",
        "定时任务宿主暂不可接纳运行，请稍后重试。",
        "retry"
      )
  }

  runNow(id, expectedRevision, requestId, signal) {
    return this.write(
      "scheduleRunNow",
      requestId,
      { id, expectedRevision },
      signal,
      (data, now) => {
        const task = taskFor(data, id, expectedRevision)
        this.ensureOwner()
        if (data.ownerEpoch !== this.epoch)
          throw scheduleError(
            "ownership_lost",
            "定时任务宿主的执行权已变更，请重新读取。",
            "restart"
          )
        const running = data.runs.filter(inFlightScheduleRun)
        if (running.some((run) => run.taskId === id))
          throw scheduleError("busy", "该任务已有一轮在运行。", "retry")
        if (running.length >= maxActiveRuns)
          throw scheduleError(
            "capacity",
            "定时任务运行名额已满，请稍后重试。",
            "retry"
          )
        const run = this.claim(task, "manual", null, now)
        data.runs.push(run)
        return { runId: run.id }
      }
    )
  }

  start() {
    this.started = true
    this.wake()
    return { started: true }
  }

  setFrozen(frozen) {
    if (this.frozen && !frozen) this.catchupBefore = Date.now()
    this.frozen = frozen
    this.wake()
  }

  wake(delay = 0) {
    if (!this.started || this.closed) return
    if (this.driving) {
      this.wakePending = true
      return
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.driving = this.drive()
        .catch((error) => {
          this.issue = publicFailure(error, "scheduleList").issue
          return retryMs
        })
        .then((next) => {
          this.driving = undefined
          const pending = this.wakePending
          this.wakePending = false
          this.wake(pending ? 0 : next)
        })
    }, delay)
    this.timer.unref?.()
  }

  async drive() {
    if (this.ownershipLost) return clockCheckMs
    if (!this.releaseOwnership) {
      if (this.frozen || this.closed) return clockCheckMs
      this.releaseOwnership = await this.store
        .own(() => {
          this.releaseOwnership = undefined
          this.ownershipReady = false
          this.ownershipLost = true
          this.issue = scheduleError(
            "ownership_lost",
            "定时任务宿主已失去执行权，请重启 Moon 后核对运行记录。",
            "restart"
          ).issue
          this.stopPreparations()
          this.wake()
        })
        .catch((error) => {
          if (error.code === "ELOCKED")
            throw scheduleError(
              "owner_busy",
              "当前数据的定时任务由另一宿主持有。",
              "retry"
            )
          throw error
        })
    }
    if (!this.ownershipReady) {
      await this.store.change((data) => {
        if (!this.releaseOwnership || this.closed) return { changed: false }
        data.ownerEpoch = this.epoch
        return { changed: true }
      })
      this.ownershipReady = !!this.releaseOwnership && !this.closed
      if (this.ownershipReady) this.catchupBefore = Date.now()
    }

    const recovered = new Map()
    const document = await this.store.read()
    if (
      document.ownerEpoch === this.epoch &&
      !document.runs.some(inFlightScheduleRun) &&
      this.jobs.size === 0
    ) {
      const now = Date.now()
      let delay = clockCheckMs
      for (const task of document.tasks) {
        if (task.state === "active")
          delay = Math.min(delay, Date.parse(task.nextRunAt) - now)
      }
      if (delay > 0 || this.frozen || this.closed) {
        this.issue = undefined
        return this.frozen || this.closed ? clockCheckMs : delay
      }
    }
    for (const run of document.runs.filter(
      (run) => inFlightScheduleRun(run) && run.epoch !== this.epoch
    ))
      recovered.set(run.id, await this.settle(() => this.ports.recover(run)))

    const result = await this.store.change((data, now) => {
      if (!this.ownershipReady || data.ownerEpoch !== this.epoch)
        return { changed: false, result: { next: retryMs, launch: [] } }
      let changed = false
      const finished = []
      for (const run of data.runs) {
        const outcome = this.jobs.get(run.id)?.result ?? recovered.get(run.id)
        if (!inFlightScheduleRun(run) || !outcome) continue
        this.finish(run, outcome, now)
        finished.push(run.id)
        changed = true
      }
      let next = clockCheckMs
      const running = data.runs.filter(inFlightScheduleRun)
      const activeTaskIds = new Set(running.map((run) => run.taskId))
      const launch = running.filter(
        (run) => run.epoch === this.epoch && !this.jobs.has(run.id)
      )
      const allowAutomatic = !this.frozen && !this.closed
      if (allowAutomatic) {
        const active = data.tasks
          .filter((task) => task.state === "active")
          .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
        for (const task of active) {
          const due = Date.parse(task.nextRunAt)
          if (due > now) {
            next = Math.min(next, due - now)
            break
          }
          const overlap = activeTaskIds.has(task.id)
          if (!overlap && activeTaskIds.size >= maxActiveRuns) continue
          const occurrence = scheduleOccurrence(task, due, now)
          const late =
            due <= this.catchupBefore ||
            occurrence.at > due ||
            now - due > clockCheckMs
          const run = this.claim(
            task,
            late ? "catchup" : "scheduled",
            iso(occurrence.at),
            now,
            overlap
          )
          data.runs.push(run)
          task.nextRunAt = nextIso(occurrence.next)
          if (occurrence.next === null) task.state = "ended"
          else next = Math.min(next, occurrence.next - now)
          if (!overlap) {
            activeTaskIds.add(task.id)
            launch.push(run)
          }
          changed = true
        }
      }
      return { changed, result: { next, launch, finished } }
    })
    if (!this.ownershipLost) this.issue = undefined
    for (const id of result.finished ?? []) this.jobs.delete(id)
    for (const run of result.launch) this.launch(run)
    return result.next
  }

  finish(run, result, now) {
    Object.assign(run, result, { finishedAt: iso(now) })
    delete run.definition
    delete run.epoch
  }

  async settle(action) {
    try {
      return await action()
    } catch (error) {
      return {
        status: "unknown",
        issue: publicFailure(error, "scheduleRuns").issue,
      }
    }
  }

  launch(run) {
    const controller = new AbortController()
    const job = { run, controller }
    this.jobs.set(run.id, job)
    job.done = withRequestContext(
      { source: "local", clientId: "scheduler", foreground: false },
      async () => {
        job.result = await this.settle(async () => {
          if (!this.ownershipReady || this.frozen || this.closed)
            return { status: "interrupted" }
          const data = await this.store.read()
          if (data.ownerEpoch !== this.epoch || this.frozen || this.closed)
            return { status: "interrupted" }
          return this.ports.execute(run, controller.signal, (progress) => {
            job.progress = progress
          })
        })
        this.wake()
      }
    )
  }

  stopPreparations() {
    for (const job of this.jobs.values()) job.controller.abort()
  }

  maintenanceActivities() {
    return [...this.jobs.values()]
      .filter((job) => !job.result && !job.progress?.conversationRunId)
      .map(({ run }) => ({
        id: run.id,
        kind: "conversation",
        label: run.definition.name,
        sessionId: run.sessionId,
        stoppable: false,
      }))
  }

  async close({ strict = false } = {}) {
    this.closed = true
    clearTimeout(this.timer)
    this.stopPreparations()
    await this.driving
    await Promise.allSettled([...this.jobs.values()].map((job) => job.done))
    const release = this.releaseOwnership
    if (!release) return
    try {
      await this.store.change((data, now) => {
        if (data.ownerEpoch !== this.epoch) return { changed: false }
        let changed = false
        for (const run of data.runs) {
          if (run.epoch !== this.epoch || !inFlightScheduleRun(run)) continue
          this.finish(
            run,
            this.jobs.get(run.id)?.result ?? { status: "interrupted" },
            now
          )
          changed = true
        }
        return { changed }
      })
    } catch (error) {
      if (strict) throw error
    } finally {
      this.releaseOwnership = undefined
      this.ownershipReady = false
      this.jobs.clear()
      await release()
    }
  }
}

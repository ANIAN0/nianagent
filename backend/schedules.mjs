import { pickTaskPath } from "./native-directory.mjs"
import { TaskActions } from "./task-actions.mjs"
import { searchApps, launchApp } from "./task-system.mjs"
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

const maxActiveRuns = 4
const usesAgent = (definition) =>
  !definition.steps ||
  definition.steps.some(
    (step) =>
      step.action.provider.kind === "host" &&
      step.action.provider.id === "agent"
  )
const atCapacity = (task, running) =>
  running.length >= maxActiveRuns ||
  (usesAgent(task) &&
    running.filter((run) => usesAgent(run.definition)).length >= 2)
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
  if (task.steps)
    return {
      name: task.name,
      steps: task.steps,
      timing: task.timing,
      skipMissed: task.skipMissed ?? true,
    }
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

function reviewFingerprint({ steps, timing, skipMissed = true }) {
  return createHash("sha256")
    .update(JSON.stringify(canonical({ steps, timing, skipMissed })))
    .digest("hex")
}

function requireLocal() {
  const ctx = requestContext()
  if (
    ctx.source !== "local" ||
    ctx.legacyQueue ||
    ctx.clientId === "historical-queue"
  )
    throw scheduleError("forbidden", "请在 Moon 桌面管理定时任务。", "none")
}

// The optional owner is supplied by the host tool only, never by an RPC payload.
function ownsTask(task, owner) {
  return (
    owner === undefined || task?.seals?.orchestratorParentSessionId === owner
  )
}
function requireOwner(task, owner) {
  if (!ownsTask(task, owner))
    throw scheduleError("not_found", "未找到本会话的定时任务。")
}
function scopedRequest(owner, requestId) {
  if (owner === undefined) return requestId
  return createHash("sha256")
    .update(JSON.stringify([owner, requestId]))
    .digest("hex")
}

export class ScheduleService {
  constructor(directory, ports) {
    this.store = new ScheduleStore(directory)
    this.ports = ports
    this.actionsService = new TaskActions(ports.plugins)
    this.reviews = new Map()
    this.epoch = randomUUID()
    this.jobs = new Map()
    this.started = false
    this.closed = false
    this.frozen = false
    this.catchupBefore = 0
  }

  async review(definition, signal) {
    requireLocal()
    const { steps, timing } = definition
    if (!steps) throw scheduleError("invalid_definition", "请选择动作。")
    const plan = await this.actionsService.prepare(
      steps,
      timing.kind !== "manual",
      this.ports,
      signal
    )
    const approval = randomUUID()
    if (this.reviews.size >= 128)
      this.reviews.delete(this.reviews.keys().next().value)
    this.reviews.set(approval, {
      stepTitles: plan.map((item) => item.descriptor.title),
      fingerprint: reviewFingerprint(definition),
      until: Date.now() + 15 * 60000,
    })
    return {
      approval,
      summaries: plan
        .filter((item) => item.summary)
        .map((item) => item.label + item.summary),
    }
  }

  async actions() {
    requireLocal()
    return {
      items: [...(await this.actionsService.catalog()).values()].map(
        (item) => item.descriptor
      ),
    }
  }

  async pickPath(folder, signal) {
    requireLocal()
    return { path: await pickTaskPath(folder, signal) }
  }

  apps(query) {
    requireLocal()
    return searchApps(query)
  }

  launchApp(target, signal) {
    requireLocal()
    this.ensureOwner()
    return launchApp(target, signal)
  }

  acknowledge(runId, requestId, signal) {
    return this.write(
      "scheduleAcknowledge",
      requestId,
      { runId },
      signal,
      (data) => {
        const run = data.runs.find((item) => item.id === runId)
        if (run?.status !== "unknown")
          throw scheduleError("status", "仅可核对结果未知的记录。")
        run.acknowledged = true
        return { runId }
      }
    )
  }

  async cancel(runId, requestId, signal, owner) {
    const result = await this.write(
      "scheduleCancel",
      scopedRequest(owner, requestId),
      owner === undefined ? { runId } : { runId, owner },
      signal,
      (data) => {
        this.ensureOwner()
        const run = data.runs.find((item) => item.id === runId)
        requireOwner(run, owner)
        if (
          !run ||
          data.ownerEpoch !== this.epoch ||
          run.epoch !== this.epoch ||
          !inFlightScheduleRun(run)
        )
          throw scheduleError("not_running", "运行已结束或执行权已变更。")
        run.cancelRequested = true
        return { runId }
      }
    )
    this.jobs.get(runId)?.controller.abort()
    return result
  }

  preview(timing) {
    requireLocal()
    const now = Date.now()
    if (timing.kind === "manual")
      throw scheduleError("manual", "手动任务没有排期。")
    const rule = prepareScheduleTiming(timing, now)
    return {
      nextRunAt: iso(scheduleNext(rule, now)),
      timeZone: rule.timing.timeZone,
    }
  }

  projectRun(run) {
    const result = {
      ...savedScheduleRun(run),
      ...(inFlightScheduleRun(run)
        ? this.jobs.get(run.id)?.progress
        : undefined),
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

  async list(state, query, limit, cursor, favorites, _signal, owner) {
    requireLocal()
    const data = await this.store.read()
    const search = query?.trim().toLocaleLowerCase()
    const filtered = data.tasks.filter(
      (item) =>
        ownsTask(item, owner) &&
        (!state || item.state === state) &&
        (!search || item.name.toLocaleLowerCase().includes(search))
    )
    const pinned = new Set(favorites)
    filtered
      .reverse()
      .sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)))
    const paged = page(filtered, limit, cursor)
    return {
      ...paged,
      items: paged.items.map((item) => {
        const {
          steps: _steps,
          stepTitles: _stepTitles,
          skipMissed: _skipMissed,
          prompt: _prompt,
          connectionId: _connectionId,
          modelId: _modelId,
          thinking: _thinking,
          permissionMode: _permissionMode,
          ...summary
        } = this.projectTask(item, data.runs)
        return summary
      }),
      ...(this.issue
        ? { runtimeIssue: this.issue }
        : data.quarantine?.length
          ? {
              runtimeIssue: scheduleError(
                "isolated",
                data.quarantine.some((row) => row?.group === "unsupported")
                  ? "旧格式任务文件已隔离。任务中心仅使用 v2 数据，请重新创建所需任务。"
                  : "已隔离 " +
                      data.quarantine.length +
                      " 条异常记录，相关排期已停止。其他任务可继续使用。"
              ).issue,
            }
          : {}),
    }
  }

  async get(id) {
    requireLocal()
    const data = await this.store.read()
    return this.projectTask(taskFor(data, id), data.runs)
  }

  async runs(id, limit, cursor, _signal, owner) {
    requireLocal()
    const data = await this.store.read()
    requireOwner(taskFor(data, id), owner)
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
        if (
          data.quarantine?.some(
            (row) =>
              row?.group === "receipts" &&
              row.item?.receipt?.operation === operation &&
              row.item.receipt.requestId === requestId
          )
        )
          throw scheduleError(
            "receipt_invalid",
            "该请求回执异常，请先核对实际执行结果。"
          )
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
        let receipt = result
        if (result.state === "committed" && result.result?.name) {
          const {
            steps: _steps,
            prompt: _prompt,
            approval: _approval,
            ...summary
          } = result.result
          receipt = { ...result, result: summary }
        }
        data.receipts.push({ fingerprint, savedAt: now, receipt })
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

  async definition(input, signal, seals) {
    const name = input.name.trim()
    if (name && input.steps) {
      const review = this.reviews.get(input.approval)
      const { steps, timing, skipMissed = true } = input
      if (
        !review ||
        review.until < Date.now() ||
        review.fingerprint !== reviewFingerprint(input)
      )
        throw scheduleError(
          "review",
          "任务内容已变化或确认已过期，请重新核对。"
        )
      await this.actionsService.confirm(
        steps,
        timing.kind !== "manual",
        this.ports,
        signal
      )
      return {
        name,
        steps,
        timing,
        skipMissed,
        stepTitles: review.stepTitles,
      }
    }
    if (
      input.approval ||
      input.skipMissed !== undefined ||
      !name ||
      !input.prompt?.trim() ||
      !input.workspaceId ||
      !input.modelId ||
      !input.connectionId ||
      !input.thinking ||
      !input.permissionMode
    )
      throw scheduleError(
        "invalid_definition",
        "请填写任务名称和执行指令。",
        "none"
      )
    const permissionMode = await this.ports.validate(input, signal, seals)
    return {
      ...input,
      name,
      permissionMode: permissionMode ?? input.permissionMode,
    }
  }

  create(requestId, definition, state, signal, seals) {
    return this.write(
      "scheduleCreate",
      scopedRequest(seals?.orchestratorParentSessionId, requestId),
      { definition, state, seals },
      signal,
      async (data, now) => {
        const rule = prepareScheduleTiming(definition.timing, now)
        const config = await this.definition(definition, signal, seals)
        const task = {
          id: randomUUID(),
          revision: 1,
          ...config,
          seals,
          ...rule,
          state: rule.timing.kind === "manual" ? "manual" : state,
          nextRunAt:
            rule.timing.kind !== "manual" && state === "active"
              ? nextIso(scheduleNext(rule, now))
              : null,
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
        if (patch.steps && !previous.steps)
          throw scheduleError("kind", "请新建动作任务。")
        const rule = patch.timing
          ? prepareScheduleTiming(patch.timing, now, previous)
          : previous
        const definition = await this.definition(
          { ...defOf(previous), ...patch },
          signal,
          previous.seals
        )
        const current = {
          ...previous,
          ...definition,
          timing: rule.timing,
          revision: previous.revision + 1,
          updatedAt: iso(now),
        }
        if (rule !== previous) {
          current.anchor = rule.anchor
          current.targetAt = rule.targetAt
          if (rule.timing.kind === "manual") current.state = "manual"
          else if (current.state === "ended" || current.state === "manual")
            current.state = "paused"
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
        if (task.state === "manual")
          throw scheduleError("manual", "请先设置排期。")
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

  remove(id, expectedRevision, requestId, signal, owner) {
    return this.write(
      "scheduleRemove",
      scopedRequest(owner, requestId),
      { id, expectedRevision, owner },
      signal,
      (data) => {
        if (owner !== undefined) requireOwner(taskFor(data, id), owner)
        const task = taskFor(data, id, expectedRevision)
        if (
          data.runs.some((run) => run.taskId === id && inFlightScheduleRun(run))
        )
          throw scheduleError(
            "busy",
            task.steps
              ? "请先停止本轮任务或等待结束。"
              : "请先等待本轮结束，或打开会话停止本轮。",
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
      seals: task.seals,
      trigger,
      scheduledAt,
      startedAt: iso(now),
      finishedAt: null,
      status: "preparing",
    }
    if (task.steps && !skipped)
      return {
        ...run,
        definition: defOf(task),
        epoch: this.epoch,
        progress: [],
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
        if (atCapacity(task, running))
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

  async recoverRun(run) {
    if (!run.definition.steps) return this.ports.recover(run)
    const last = run.progress?.at(-1)
    if (!last) return { status: "interrupted" }
    const complete = run.progress.length === run.definition.steps.length
    if (last.status === "completed")
      return { status: complete ? "completed" : "interrupted" }
    if (last.status !== "running") return { status: last.status }
    const action = run.definition.steps.find(
      (s) => s.id === last.stepId
    )?.action
    if (
      action?.provider.kind === "host" &&
      action.provider.id === "agent" &&
      run.sessionId
    ) {
      const result = await this.ports.recover(run)
      if (result.status !== "completed" || complete) return result
      return { ...result, status: "interrupted" }
    }
    return {
      status: "unknown",
      issue: scheduleError(
        "unknown",
        "上轮动作中断，继续前请先核对执行结果。",
        "check"
      ).issue,
    }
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
    // An uncertain write acknowledgement may have skipped cancel()'s local abort.
    for (const run of document.runs)
      if (
        run.epoch === this.epoch &&
        run.cancelRequested &&
        inFlightScheduleRun(run)
      )
        this.jobs.get(run.id)?.controller.abort()
    for (const run of document.runs.filter(
      (run) => inFlightScheduleRun(run) && run.epoch !== this.epoch
    ))
      recovered.set(run.id, await this.settle(() => this.recoverRun(run)))

    const result = await this.store.change((data, now) => {
      if (!this.ownershipReady || data.ownerEpoch !== this.epoch)
        return { changed: false, result: { next: retryMs, launch: [] } }
      let changed = false
      const finished = []
      for (const run of data.runs) {
        const outcome = this.jobs.get(run.id)?.result ?? recovered.get(run.id)
        if (!inFlightScheduleRun(run) || !outcome) continue
        this.finish(data, run, outcome, now)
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
          if (!overlap && atCapacity(task, running)) continue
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
            overlap || (late && task.skipMissed === true)
          )
          data.runs.push(run)
          task.nextRunAt = nextIso(occurrence.next)
          if (occurrence.next === null) task.state = "ended"
          else next = Math.min(next, occurrence.next - now)
          if (inFlightScheduleRun(run)) {
            running.push(run)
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

  finish(data, run, result, now) {
    Object.assign(run, result, { finishedAt: iso(now) })
    if (run.cancelRequested && run.status === "interrupted")
      run.status = "cancelled"
    if (run.progress?.at(-1)?.status === "running") {
      Object.assign(run.progress.at(-1), {
        status: run.status,
        finishedAt: run.finishedAt,
      })
    }
    if (run.progress && run.definition?.steps) {
      for (const step of run.definition.steps.slice(run.progress.length)) {
        run.progress.push({
          stepId: step.id,
          title: step.action.operation.slice(0, 120),
          status: "skipped",
          startedAt: run.finishedAt,
          finishedAt: run.finishedAt,
        })
      }
    }
    if (
      run.status === "unknown" ||
      (run.status === "failed" &&
        run.trigger !== "manual" &&
        (run.progress ||
          [
            "schedule_authorization",
            "schedule_workspace",
            "schedule_model",
            "schedule_preflight",
          ].includes(run.issue?.code)))
    ) {
      const task = data.tasks.find((t) => t.id === run.taskId)
      if (task?.state === "active" && task.revision === run.taskRevision) {
        if (run.issue)
          run.issue = {
            ...run.issue,
            summary: run.issue.summary.slice(0, 480) + " 排期已暂停。",
          }
        task.state = "paused"
        task.nextRunAt = null
        task.revision++
        task.updatedAt = iso(now)
      }
    }
    delete run.seals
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

  async checkpoint(id, progress, identity) {
    await this.store.change((data) => {
      const run = data.runs.find((r) => r.id === id)
      if (
        !this.ownershipReady ||
        data.ownerEpoch !== this.epoch ||
        run?.epoch !== this.epoch ||
        !inFlightScheduleRun(run)
      )
        throw scheduleError("ownership_lost", "当前任务执行权已变化。")
      if (
        progress.status === "running" &&
        (this.closed || this.frozen || run.cancelRequested)
      )
        throw scheduleError("stopped", "已停止本轮任务。")
      run.status = "running"
      if (identity.sessionId) {
        delete run.sessionAvailable
        delete run.conversationRunId
        run.sessionId = identity.sessionId
        run.clientRequestId = identity.clientRequestId
      }
      if (identity.sessionAvailable) run.sessionAvailable = true
      if (identity.conversationRunId)
        run.conversationRunId = identity.conversationRunId
      if (run.progress.at(-1)?.stepId === progress.stepId) run.progress.pop()
      run.progress.push({ ...progress })
      return { changed: true }
    })
  }

  // The stop target belongs to this invocation, never to the previous step.
  async executeAgent(job, child, signal, progress) {
    let target, stopping
    const stop = () => {
      if (!target || stopping) return
      stopping = Promise.resolve()
        .then(() => this.ports.stopAgent(child.sessionId, target))
        .catch(() => {
          job.stopIssue = scheduleError(
            "stop_unconfirmed",
            "会话停止未确认，请核对本轮会话结果。",
            "check"
          ).issue
          job.progress = { ...job.progress, issue: job.stopIssue }
        })
    }
    signal.addEventListener("abort", stop, { once: true })
    try {
      if (signal.aborted) return { status: "interrupted" }
      return await this.ports.execute(
        child,
        signal,
        ({ conversationRunId }) => {
          if (!conversationRunId || target) return
          target = conversationRunId
          progress({
            status: "running",
            sessionAvailable: true,
            conversationRunId,
          })
          if (signal.aborted) stop()
        }
      )
    } finally {
      signal.removeEventListener("abort", stop)
      await stopping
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
          const data = await this.store.read()
          const current = data.runs.find((item) => item.id === run.id)
          if (
            !this.ownershipReady ||
            this.closed ||
            this.frozen ||
            data.ownerEpoch !== this.epoch ||
            current?.epoch !== this.epoch ||
            !inFlightScheduleRun(current)
          )
            return { status: "interrupted" }
          if (current.cancelRequested) return { status: "cancelled" }
          if (controller.signal.aborted) return { status: "interrupted" }
          const progress = (value) => {
            job.progress = value
          }
          const execute = (child, signal, report) =>
            this.executeAgent(job, child, signal, report)
          if (current.definition.steps) {
            return this.actionsService.execute(
              current,
              { ...this.ports, execute },
              controller.signal,
              (step, identity) => this.checkpoint(current.id, step, identity),
              progress
            )
          }
          return execute(current, controller.signal, progress)
        })
        if (job.stopIssue)
          job.result.issue = job.result.issue
            ? {
                ...job.result.issue,
                summary:
                  job.result.issue.summary.slice(0, 400) +
                  " " +
                  job.stopIssue.summary,
              }
            : job.stopIssue
        this.wake()
      }
    )
  }

  stopPreparations() {
    for (const job of this.jobs.values()) job.controller.abort()
  }

  maintenanceActivities() {
    return [...this.jobs.values()]
      .filter(
        (job) =>
          !job.result &&
          (job.run.definition?.steps || !job.progress?.conversationRunId)
      )
      .map(({ run }) => ({
        id: run.id,
        kind: "conversation",
        label: run.definition.name,
        sessionId: run.sessionId ?? null,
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
            data,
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

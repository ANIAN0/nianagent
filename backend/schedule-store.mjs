import { mkdir, readFile, readdir, rename } from "node:fs/promises"
import { join } from "node:path"
import lockfile from "proper-lockfile"
import { replaceJson, withAcquiredLock } from "./atomic-file.mjs"
import { operationError } from "./operation-issue.mjs"
import { assertSchema, schemas } from "./schema.mjs"
import { normalizeScheduleTiming } from "./schedule-time.mjs"

export const inFlightScheduleRun = (run) =>
  run.status === "preparing" || run.status === "running"
const month = 30 * 24 * 60 * 60 * 1000

export function savedScheduleTask(task) {
  const {
    seals: _seals,
    anchor: _anchor,
    targetAt: _targetAt,
    ...result
  } = task
  return { ...result, lastRunStatus: null }
}

export function savedScheduleRun(run) {
  const {
    seals: _seals,
    epoch: _epoch,
    definition: _definition,
    ...result
  } = run
  return result
}

function validateDocument(data, isolate = false) {
  if (
    data?.version !== 2 ||
    !Array.isArray(data.tasks) ||
    !Array.isArray(data.runs) ||
    !Array.isArray(data.receipts)
  )
    throw new Error("invalid schedule document")
  if (
    data.ownerEpoch !== undefined &&
    !/^[a-zA-Z0-9_-]{1,128}$/.test(data.ownerEpoch)
  )
    throw new Error("invalid schedule owner")
  const quarantine = (data.quarantine ??= [])
  if (!Array.isArray(quarantine)) throw new Error("invalid quarantine")
  function keepValid(group, key, validate) {
    const counts = new Map()
    for (const item of data[group]) {
      const id = key(item)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    data[group] = data[group].filter((item) => {
      try {
        if (counts.get(key(item)) !== 1) throw new Error("duplicate record")
        validate(item)
        return true
      } catch (error) {
        if (!isolate) throw error
        quarantine.push({ group, item })
        if (group === "runs") {
          const task = data.tasks.find((t) => t.id === item?.taskId)
          if (task?.state === "active") {
            task.state = "paused"
            task.nextRunAt = null
            task.revision++
          }
        }
        return false
      }
    })
  }
  const taskIds = new Set()
  keepValid(
    "tasks",
    (t) => t?.id,
    (task) => {
      assertSchema(schemas.ScheduleTask, savedScheduleTask(task))
      normalizeScheduleTiming(task.timing)
      if (
        (task.timing.kind === "manual") !== (task.state === "manual") ||
        (task.steps
          ? !task.steps.length
          : !task.prompt ||
            !task.workspaceId ||
            !task.connectionId ||
            !task.modelId ||
            !task.permissionMode ||
            !task.thinking)
      )
        throw new Error("invalid task definition")
      if (
        taskIds.has(task.id) ||
        (task.state === "active") !== (task.nextRunAt !== null) ||
        (task.nextRunAt !== null &&
          !Number.isFinite(Date.parse(task.nextRunAt))) ||
        (task.timing.kind === "every" && !Number.isSafeInteger(task.anchor)) ||
        (task.timing.kind === "at" && !Number.isSafeInteger(task.targetAt))
      )
        throw new Error("invalid schedule task")
      taskIds.add(task.id)
    }
  )
  const runIds = new Set()
  keepValid(
    "runs",
    (r) => r?.id,
    (run) => {
      assertSchema(schemas.ScheduleRun, savedScheduleRun(run))
      if (runIds.has(run.id) || !taskIds.has(run.taskId))
        throw new Error("invalid schedule run")
      if (inFlightScheduleRun(run)) {
        assertSchema(schemas.ScheduleDefinition, run.definition)
        if (
          !run.epoch ||
          (run.definition.steps && !Array.isArray(run.progress)) ||
          (!run.definition.steps && (!run.sessionId || !run.clientRequestId))
        )
          throw new Error("invalid run identity")
      }
      runIds.add(run.id)
    }
  )
  const requests = new Set()
  keepValid(
    "receipts",
    (row) => [row?.receipt?.operation, row?.receipt?.requestId].join(":"),
    ({ fingerprint, savedAt, receipt }) => {
      assertSchema(schemas.ScheduleReceipt, receipt)
      const key = `${receipt.operation}:${receipt.requestId}`
      if (
        requests.has(key) ||
        !/^[a-f0-9]{64}$/.test(fingerprint) ||
        !Number.isSafeInteger(savedAt) ||
        receipt.state === "unknown"
      )
        throw new Error("invalid schedule receipt")
      requests.add(key)
    }
  )
}

function prune(data, now) {
  const counts = new Map()
  const keep = new Set()
  for (let index = data.runs.length - 1; index >= 0; index--) {
    const run = data.runs[index]
    const count = (counts.get(run.taskId) ?? 0) + 1
    counts.set(run.taskId, count)
    if (
      count === 1 ||
      inFlightScheduleRun(run) ||
      (run.status === "unknown" && !run.acknowledged) ||
      (count <= 200 && Date.parse(run.startedAt) >= now - month)
    )
      keep.add(run.id)
  }
  data.runs = data.runs.filter((run) => keep.has(run.id))
  data.receipts = data.receipts.filter((item) => item.savedAt >= now - month)
}

function emptyLegacyStore(data) {
  return (
    data?.version === 1 &&
    ["tasks", "runs", "receipts"].every(
      (key) => Array.isArray(data[key]) && data[key].length === 0
    ) &&
    (!("quarantine" in data) ||
      (Array.isArray(data.quarantine) && !data.quarantine.length))
  )
}

export class ScheduleStore {
  constructor(directory) {
    this.directory = directory
    this.file = join(directory, "schedules.json")
  }

  async emptyLegacyBackup() {
    // Early v2 markers did not record counts. Keep the warning if ambiguous.
    const backups = (
      await readdir(this.directory, { withFileTypes: true })
    ).filter((file) => /^schedules\.unsupported-\d+\.json$/.test(file.name))
    if (backups.length !== 1 || !backups[0].isFile()) return false
    const file = join(this.directory, backups[0].name)
    return emptyLegacyStore(JSON.parse(await readFile(file, "utf8")))
  }

  async read(locked = false) {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8"))
      if (
        Number.isSafeInteger(data?.version) &&
        data.version < 2 &&
        data.version > 0
      ) {
        if (locked)
          await rename(
            this.file,
            join(
              this.directory,
              "schedules.unsupported-" + Date.now() + ".json"
            )
          )
        return {
          version: 2,
          tasks: [],
          runs: [],
          receipts: [],
          quarantine: emptyLegacyStore(data)
            ? []
            : [{ group: "unsupported", version: data.version }],
        }
      }
      if (data?.version !== 2)
        throw operationError(
          "schedule_version",
          "任务中心仅支持 v2 数据，请检查 schedules.json 的版本。",
          "reload"
        )
      validateDocument(data, true)
      const legacy = data.quarantine.filter(
        (row) => row?.group === "unsupported" && row.version === 1
      )
      if (legacy.length === 1) {
        this.emptyBackup ??= this.emptyLegacyBackup().catch(() => false)
        if (await this.emptyBackup)
          data.quarantine = data.quarantine.filter((row) => row !== legacy[0])
      }
      return data
    } catch (error) {
      if (error.issue?.code === "schedule_version") throw error
      if (error.code === "ENOENT")
        return { version: 2, tasks: [], runs: [], receipts: [] }
      throw Object.assign(
        operationError(
          "schedule_storage",
          "无法读取定时任务数据，请检查存储。原文件已保留。",
          "reload"
        ),
        { cause: error }
      )
    }
  }

  async change(change, signal) {
    signal?.throwIfAborted()
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const unlock = await lockfile.lock(this.file, {
      realpath: false,
      retries: { retries: 30, minTimeout: 25, maxTimeout: 250 },
    })
    return withAcquiredLock(unlock, async (committed) => {
      signal?.throwIfAborted()
      const data = await this.read(true)
      const now = Date.now()
      const outcome = await change(data, now)
      if (outcome.changed) {
        prune(data, now)
        validateDocument(data)
        await replaceJson(this.file, data, { signal })
        committed()
      }
      return outcome.result
    })
  }

  own(onCompromised) {
    return lockfile.lock(`${this.file}.owner`, {
      realpath: false,
      lockfilePath: `${this.file}.owner.lock`,
      stale: 30_000,
      onCompromised,
    })
  }
}

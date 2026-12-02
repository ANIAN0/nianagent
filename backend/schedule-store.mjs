import { mkdir, readFile } from "node:fs/promises"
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
  const { anchor: _anchor, targetAt: _targetAt, ...result } = task
  return { ...result, lastRunStatus: null }
}

export function savedScheduleRun(run) {
  const { epoch: _epoch, definition: _definition, ...result } = run
  return result
}

function validateDocument(data) {
  if (
    data?.version !== 1 ||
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
  const taskIds = new Set()
  for (const task of data.tasks) {
    assertSchema(schemas.ScheduleTask, savedScheduleTask(task))
    normalizeScheduleTiming(task.timing)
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
  const runIds = new Set()
  for (const run of data.runs) {
    assertSchema(schemas.ScheduleRun, savedScheduleRun(run))
    if (runIds.has(run.id) || !taskIds.has(run.taskId))
      throw new Error("invalid schedule run")
    if (inFlightScheduleRun(run)) {
      assertSchema(schemas.ScheduleDefinition, run.definition)
      if (!run.epoch || !run.sessionId || !run.clientRequestId)
        throw new Error("invalid run identity")
    }
    runIds.add(run.id)
  }
  const requests = new Set()
  for (const { fingerprint, savedAt, receipt } of data.receipts) {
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
      run.status === "unknown" ||
      (count <= 200 && Date.parse(run.startedAt) >= now - month)
    )
      keep.add(run.id)
  }
  data.runs = data.runs.filter((run) => keep.has(run.id))
  data.receipts = data.receipts.filter((item) => item.savedAt >= now - month)
}

export class ScheduleStore {
  constructor(directory) {
    this.directory = directory
    this.file = join(directory, "schedules.json")
  }

  async read() {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8"))
      validateDocument(data)
      return data
    } catch (error) {
      if (error.code === "ENOENT")
        return { version: 1, tasks: [], runs: [], receipts: [] }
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
      const data = await this.read()
      const now = Date.now()
      const outcome = await change(data, now)
      if (outcome.changed) {
        prune(data, now)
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

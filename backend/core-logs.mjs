// @ts-check
import { redactSensitive } from "./redact.mjs"

const transportRecord = (record) => ({
  schemaVersion: record.schemaVersion,
  timestamp: record.timestamp,
  level: record.level,
  process: record.process,
  module: record.module,
  event: record.event,
  traceId: record.traceId,
  operationId: record.operationId,
  ...(Number.isFinite(record.durationMs)
    ? { durationMs: record.durationMs }
    : {}),
  outcome: record.outcome ?? "",
  ...(record.repeated ? { repeated: record.repeated } : {}),
  ...(record.error && typeof record.error === "object"
    ? {
        error: {
          code: record.error.code,
          errorId: record.error.errorId,
          cause: redactSensitive(record.error.cause),
          ...(record.error.frames
            ? { frames: redactSensitive(record.error.frames) }
            : {}),
        },
      }
    : {}),
})

export function createCoreLogsService({ logs, operationLog }) {
  return {
    async query(input, signal) {
      signal?.throwIfAborted()
      return await logs.query(input)
    },
    async detail(id, signal) {
      signal?.throwIfAborted()
      return await logs.detail(id)
    },
    async operationQuery(input, signal) {
      signal?.throwIfAborted()
      if (!operationLog?.query || !operationLog?.status)
        throw new Error("传输终态日志端口未装配。")
      const records = await operationLog.query(input)
      const status = operationLog.status()
      return {
        records: records.map(transportRecord),
        dropped: status.dropped,
        queued: status.queued,
        issue: status.issue,
      }
    },
  }
}

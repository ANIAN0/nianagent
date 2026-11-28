import { randomUUID } from "node:crypto"
import { redactSensitive } from "./redact.mjs"

export function createPluginTasks(pluginId, scope, processes, emit) {
  const records = new Map()
  const history = []
  const find = (key) =>
    records.get(key) ||
    [...records.values()].reverse().find((item) => item.snapshot.key === key)
  function notify(id, phase) {
    // Notifications are advisory. A disconnected listener cannot reject task.done.
    try {
      emit("task-changed", { id, phase })
    } catch {
      /* The snapshot remains readable. */
    }
  }
  function run(spec) {
    scope.guard("后台任务")
    if (
      typeof spec.key !== "string" ||
      !spec.key ||
      typeof spec.kind !== "string" ||
      !spec.kind ||
      typeof spec.safeSummary !== "string" ||
      typeof spec.initialMessage !== "string" ||
      typeof spec.execute !== "function"
    ) {
      throw new Error("后台任务定义不完整。")
    }
    if (find(spec.key)?.snapshot.terminal === false)
      throw new Error("同名任务正在进行。")
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, scope.signal])
    const id = randomUUID()
    const policy = spec.onQuiesce ?? "cancel"
    let state = {
      id,
      pluginId,
      key: spec.key,
      kind: spec.kind,
      phase: "running",
      terminal: false,
      message: spec.initialMessage,
      safeSummary: redactSensitive(spec.safeSummary).slice(0, 120),
      meta: structuredClone(spec.meta ?? {}),
      startedAt: new Date().toISOString(),
    }
    function publish(patch) {
      state = { ...state, ...patch }
      notify(id, state.phase)
    }
    function cancel() {
      if (state.terminal || signal.aborted) return false
      publish({ phase: "cancelling" })
      controller.abort()
      return true
    }
    const done = Promise.resolve().then(async () => {
      let patch
      try {
        signal.throwIfAborted()
        const result = await spec.execute({
          signal,
          exec: (options) => {
            if (state.terminal) throw new Error("任务已结束。")
            return processes.execForTask({
              ...options,
              signal: options.signal
                ? AbortSignal.any([signal, options.signal])
                : signal,
              onQuiesce: policy,
            })
          },
          report({ message, safeSummary, progress, meta }) {
            if (state.terminal || signal.aborted) return
            if (progress !== undefined && !Number.isFinite(progress))
              throw new Error("任务进度须为有限数值。")
            publish({
              message: message ?? state.message,
              safeSummary: redactSensitive(
                safeSummary ?? state.safeSummary
              ).slice(0, 120),
              progress: progress ?? state.progress,
              meta: { ...state.meta, ...structuredClone(meta) },
            })
          },
        })
        signal.throwIfAborted()
        patch = { phase: "done", result: structuredClone(result) }
      } catch (error) {
        patch = {
          phase: signal.aborted ? "cancelled" : "failed",
          error: redactSensitive(error?.message || String(error)),
        }
      }
      publish({
        ...patch,
        terminal: true,
        finishedAt: new Date().toISOString(),
      })
      history.push(id)
      if (history.length > 32) records.delete(history.shift())
      return structuredClone(state)
    })
    const handle = {
      id,
      key: spec.key,
      get snapshot() {
        return structuredClone(state)
      },
      cancel,
      done,
    }
    records.set(id, {
      id,
      handle,
      get snapshot() {
        return state
      },
      policy,
    })
    notify(id, state.phase)
    return handle
  }
  const tasks = {
    run,
    get: (key) => find(key)?.handle,
    cancel: (key) => find(key)?.handle.cancel() ?? false,
    list: (filter = {}) =>
      [...records.values()]
        .filter(
          ({ snapshot }) =>
            (!filter.kind || snapshot.kind === filter.kind) &&
            (!filter.activeOnly || !snapshot.terminal)
        )
        .map(({ handle }) => handle.snapshot),
  }
  return {
    tasks,
    async stop(all) {
      await Promise.all(
        [...records.values()]
          .filter(
            (item) =>
              !item.snapshot.terminal && (all || item.policy === "cancel")
          )
          .map(({ handle }) => {
            handle.cancel()
            return handle.done
          })
      )
    },
    summary() {
      return [...records.values()].map(
        ({
          snapshot: {
            id,
            pluginId,
            kind,
            phase,
            terminal,
            safeSummary,
            progress,
            startedAt,
            finishedAt,
          },
        }) => ({
          id,
          pluginId,
          kind,
          phase,
          terminal,
          safeSummary,
          ...(progress !== undefined && { progress }),
          startedAt,
          ...(finishedAt && { finishedAt }),
        })
      )
    },
  }
}

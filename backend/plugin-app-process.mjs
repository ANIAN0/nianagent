import { fileURLToPath } from "node:url"
import { bounded } from "./plugin-scope.mjs"
import { operationError } from "./operation-issue.mjs"
import { check, isSharedCandidate } from "./plugin-primitives.mjs"
import { requestContext, withRequestContext } from "./request-context.mjs"

const worker = fileURLToPath(
  new URL("./plugin-app-worker.mjs", import.meta.url)
)
const protocolPrefix = "moon-app/1 "
const transportLimit = 16 * 1024 * 1024
const allowed = {
  storage: new Set(["readJson", "writeJson"]),
  secrets: new Set(["getGroup", "setGroup", "deleteGroup", "migrateGroupOnce"]),
  processes: new Set(["exec", "supervise", "stop", "write"]),
  projects: new Set([
    "list",
    "register",
    "unregister",
    "relocate",
    "updateMetadata",
  ]),
  capabilities: new Set(["providers", "defaultProvider"]),
  intents: new Set(["dispatch"]),
  resources: new Set(["resolve", "resolveMany"]),
  observe: new Set(["start", "stop"]),
  workspaces: new Set(["pickDirectory"]),
  materials: new Set(["selection", "prepare"]),
  mcp: new Set([
    "cleanupEvidence",
    "definitions",
    "servers",
    "projectServer",
    "personal",
    "removeVerified",
    "saveDefinition",
    "trust",
    "verify",
  ]),
  diagnostics: new Set(["append"]),
  workbench: new Set(["connection", "status", "quiesce", "resume", "close"]),
  desktop: new Set([
    "setTranslationEnabled",
    "subscribeTranslationRequest",
    "replyTranslation",
    "setScreenPinHotkeysEnabled",
    "subscribeScreenPinHotkey",
    "subscribeOverlayAction",
    "subscribeAgentRunFinished",
    "subscribeAgentActivity",
    "agentActivitySummary",
    "overlayPanel",
    "workbenchSessionUrl",
  ]),
  host: new Set(["dispatch"]),
}

const desktopCapabilityKey = {
  setTranslationEnabled: "setTranslationEnabled",
  subscribeTranslationRequest: "onTranslationRequest",
  replyTranslation: "replyTranslation",
  setScreenPinHotkeysEnabled: "setScreenPinHotkeysEnabled",
  subscribeScreenPinHotkey: "onScreenPinHotkey",
  subscribeOverlayAction: "onOverlayAction",
  subscribeAgentRunFinished: "onAgentRunFinished",
  subscribeAgentActivity: "onAgentActivityChange",
  agentActivitySummary: "agentActivitySummary",
  overlayPanel: "overlayPanel",
  workbenchSessionUrl: "workbenchSessionUrl",
}

const desktopSwitches = new Set([
  "setTranslationEnabled",
  "setScreenPinHotkeysEnabled",
])

const desktopEvents = {
  subscribeTranslationRequest: "translationRequest",
  subscribeScreenPinHotkey: "screenPinHotkey",
  subscribeOverlayAction: "overlayAction",
  subscribeAgentRunFinished: "agentRunFinished",
  subscribeAgentActivity: "agentActivity",
}

export function canCallAppHost(caps, group, key) {
  if (!Object.hasOwn(allowed, group) || !allowed[group].has(key)) return false
  if (group === "workbench") return typeof caps.workbench === "function"
  if (group === "observe") return typeof caps.observe === "function"
  if (group === "desktop")
    return typeof caps[desktopCapabilityKey[key]] === "function"
  return (
    typeof (group === "host" ? caps : caps[group])?.[
      group === "processes" && ["stop", "write"].includes(key)
        ? "supervise"
        : key
    ] === "function"
  )
}

export function createProcessApplication(build, runtime, options) {
  const spec = build.manifest
  const caps = runtime.capabilities
  const allowedForBuild = (group, key) => canCallAppHost(caps, group, key)
  const calls = new Map()
  let sequence = 0
  let processHandle,
    booting,
    idle,
    closing,
    closed = false,
    paused = false,
    keepAlive = false
  let policy = options.policy ?? "demand"
  let restoreOverlay = false
  let taskLeases = 0
  let activity = 0
  let status = "按需启动"
  const hostWork = new Set()
  const hostCalls = new Map()
  const services = new Map()
  const desktopSubscriptions = new Set()
  const consumerObservations = new Map()
  const providerObservations = new Map()
  const workerSwitches = new WeakMap()
  let workbenchSupervisor
  let taskSummary = []
  let lastContext

  function getWorkbench() {
    return (workbenchSupervisor ??= caps.workbench({
      status: {},
    }))
  }

  async function releaseWorkbench() {
    const current = workbenchSupervisor
    workbenchSupervisor = undefined
    if (current) await current.close()
  }

  function failPending(error) {
    for (const call of calls.values()) call.reject(error)
    calls.clear()
  }

  async function stopConsumer(id, record = consumerObservations.get(id)) {
    if (!record || record.cancelled) return
    record.cancelled = true
    if (consumerObservations.get(id) === record) consumerObservations.delete(id)
    record.controller.abort()
    await record.subscription?.close()
  }

  function releaseWorkerResources() {
    keepAlive = false
    activity = 0
    taskSummary = []
    for (const controller of hostCalls.values()) controller.abort()
    for (const { child } of services.values()) void child.stop().catch(() => {})
    for (const stop of desktopSubscriptions) {
      try {
        stop()
      } catch {
        // Other subscriptions still need to be released.
      }
    }
    desktopSubscriptions.clear()
    for (const [id, record] of consumerObservations) {
      void stopConsumer(id, record).catch(() => {})
    }
    for (const obs of providerObservations.values()) {
      obs.signal?.removeEventListener("abort", obs.onAbort)
      try {
        obs.emit({ type: "closed", reason: "观察提供者进程已退出。" })
      } catch {
        // Ignore consumer emit error during cleanup.
      }
    }
    providerObservations.clear()
    if (!closed && !closing && typeof caps.overlayPanel === "function")
      void caps.overlayPanel("destroy").catch(() => {})
    // The module registration belongs to the enabled plugin, not the worker.
  }

  function canRelease() {
    return (
      processHandle &&
      policy === "demand" &&
      !closing &&
      !paused &&
      !booting &&
      !taskLeases &&
      !keepAlive &&
      !(options.overlay && services.size) &&
      !activity &&
      !hostWork.size &&
      !consumerObservations.size &&
      !providerObservations.size &&
      ![...services.values()].some((service) => service.keep) &&
      !taskSummary.some((item) => !item.terminal) &&
      [...calls.values()].every(
        (call) =>
          ["execute", "preflight"].includes(call.method) && call.signal?.aborted
      )
    )
  }

  function scheduleIdle() {
    clearTimeout(idle)
    if (!canRelease()) return
    // 只剩已取消请求时给插件释放资源的时间，然后回收不响应取消的进程。
    idle = setTimeout(
      () => {
        if (!canRelease()) return
        void release().catch(() => {
          status = "子进程退出未确认"
        })
      },
      calls.size ? 4000 : (spec.appIdleMs ?? 30_000)
    )
    idle.unref()
  }

  function send(handle, packet) {
    const data = protocolPrefix + JSON.stringify(packet)
    check(Buffer.byteLength(data) <= transportLimit, "插件子进程消息超过限制。")
    check(handle.stdin?.writable, "插件子进程通道关闭。")
    handle.stdin.write(`${data}\n`)
  }

  async function request(handle, method, value, signal, onProgress) {
    clearTimeout(idle)
    signal?.throwIfAborted()
    const id = String(++sequence)
    let onAbort
    try {
      return await new Promise((resolve, reject) => {
        let owner
        try {
          owner = lastContext = requestContext()
        } catch {
          // Process disposal can be initiated outside an authenticated transport.
        }
        calls.set(id, {
          method,
          resolve,
          reject,
          signal,
          onProgress,
          context: owner ?? (method !== "execute" ? lastContext : undefined),
        })
        onAbort = () => {
          try {
            send(handle, { type: "cancel", id })
            scheduleIdle()
          } catch {
            // The process may already have exited during cancellation.
          }
        }
        signal?.addEventListener("abort", onAbort, { once: true })
        send(handle, { type: "request", method, id, value })
      })
    } finally {
      signal?.removeEventListener("abort", onAbort)
      calls.delete(id)
      scheduleIdle()
    }
  }

  async function supervise(workerHandle, spec, signal) {
    check(
      spec.onUpdate === undefined ||
        spec.onUpdate === "wait" ||
        (spec.onUpdate === "stop" && spec.onQuiesce === "stop"),
      "更新时可停止的常驻进程必须支持冻结时停止。"
    )
    const child = await caps.processes.supervise(spec)
    if (signal.aborted) {
      await child.stop()
      signal.throwIfAborted()
    }
    services.set(child.id, {
      child,
      blocksUpdate: spec.onUpdate !== "stop",
      keep: spec.onQuiesce === "keep",
    })
    const publicHandle = { id: child.id, pid: child.pid, state: child.state }
    const forward = (channel, chunk) => {
      try {
        send(workerHandle, {
          type: "processData",
          id: child.id,
          channel,
          data: Buffer.from(chunk).toString("base64"),
        })
      } catch {
        // Output is best-effort after worker shutdown.
      }
    }
    // Send the handle before forwarding buffered output, including a startup hello.
    setImmediate(() => {
      child.stdout?.on("data", (chunk) => forward("stdout", chunk))
      child.stderr?.on("data", (chunk) => forward("stderr", chunk))
      void child.done.then(
        (result) => {
          const state = child.state
          services.delete(child.id)
          try {
            send(workerHandle, {
              type: "processExit",
              id: child.id,
              state,
              result,
            })
          } catch {
            // A closed worker cannot consume the exit notification.
          }
          scheduleIdle()
        },
        () => {
          services.delete(child.id)
          try {
            send(workerHandle, {
              type: "processExit",
              id: child.id,
              state: "crashed",
              result: { code: null, signal: null },
            })
          } catch {
            // A closed worker cannot consume the crash notification.
          }
          scheduleIdle()
        }
      )
    })
    return publicHandle
  }

  function receive(handle, line) {
    if (
      !line.startsWith(protocolPrefix) ||
      Buffer.byteLength(line) > transportLimit
    )
      return
    let packet
    try {
      packet = JSON.parse(line.slice(protocolPrefix.length))
    } catch {
      return
    }
    if (!packet || typeof packet.type !== "string") return
    if (packet.type === "response") {
      const call = calls.get(packet.id)
      if (packet.error) {
        const issue = packet.issue
        const structured =
          issue &&
          typeof issue.code === "string" &&
          /^[a-z][a-z0-9_]{0,63}$/.test(issue.code) &&
          typeof issue.summary === "string" &&
          ["retry", "none", "reload", "check", "settings", "restart"].includes(
            issue.recovery
          )
        const failure = () =>
          structured
            ? operationError(
                issue.code,
                issue.summary.slice(0, 3000),
                issue.recovery,
                typeof issue.details === "string"
                  ? issue.details.slice(0, 3000)
                  : undefined
              )
            : new Error(packet.error)
        if (call)
          call.reject(
            call.context ? withRequestContext(call.context, failure) : failure()
          )
      } else call?.resolve(packet.value)
    } else if (packet.type === "progress") {
      try {
        calls.get(packet.id)?.onProgress?.(packet.value)
      } catch {
        // Progress callbacks do not own the request result.
      }
    } else if (
      packet.type === "activity" &&
      Number.isSafeInteger(packet.value) &&
      packet.value >= 0
    ) {
      activity = packet.value
      scheduleIdle()
    } else if (packet.type === "keepAlive") {
      keepAlive = packet.value === true
      scheduleIdle()
    } else if (packet.type === "taskSummary" && Array.isArray(packet.value)) {
      taskSummary = packet.value
        .slice(-128)
        .filter((item) => item && typeof item === "object")
      scheduleIdle()
    } else if (packet.type === "hostCancel") {
      hostCalls.get(packet.id)?.abort()
    } else if (packet.type === "event" && !closed) {
      caps.emit(packet.event, packet.value)
    } else if (packet.type === "observeEmit" && !closed) {
      const obs = providerObservations.get(packet.id)
      if (obs) {
        try {
          obs.emit(packet.event)
        } catch {
          // Consumer listener error cannot crash the host receive loop.
        }
      }
    } else if (packet.type === "hostCall") {
      if (hostCalls.has(packet.id)) return
      const controller = new AbortController()
      hostCalls.set(packet.id, controller)
      const handleCall = async () => {
        try {
          check(
            allowedForBuild(packet.group, packet.key),
            "插件未获授所请求的宿主能力。"
          )
          const original = calls.get(packet.requestId)
          if (original?.method === "preflight")
            check(
              (packet.group === "storage" && packet.key === "readJson") ||
                (packet.group === "secrets" && packet.key === "getGroup"),
              "执行前检查仅允许读取插件数据和凭据。"
            )
          const cleanup =
            original?.method === "close" &&
            ((packet.group === "processes" &&
              packet.key === "exec" &&
              runtime.closeExec) ||
              (packet.group === "desktop" &&
                desktopSwitches.has(packet.key) &&
                packet.args?.[0] === false) ||
              (packet.group === "desktop" &&
                packet.key === "overlayPanel" &&
                [
                  "destroy",
                  "hotkeys.disable",
                  "typing.disable",
                  "bubble.hide",
                ].includes(packet.args?.[0])) ||
              (packet.group === "workbench" &&
                (packet.key === "close" ||
                  (packet.key === "connection" && packet.args?.[0] === true))))
          const signal = AbortSignal.any([
            controller.signal,
            original?.signal ??
              (cleanup ? controller.signal : runtime.scope.signal),
          ])
          if (packet.group !== "processes" || packet.key !== "stop")
            signal.throwIfAborted()
          const requiresLocal = [
            "projects",
            "workspaces",
            "mcp",
            "host",
          ].includes(packet.group)
          check(
            !requiresLocal || original?.context?.source === "local",
            "此宿主能力需要本机操作上下文。"
          )
          const revive = (value) => {
            if (Array.isArray(value)) return value.map(revive)
            if (!value || typeof value !== "object") return value
            if (value.$moonSignal === true && Object.keys(value).length === 1)
              return signal
            return Object.fromEntries(
              Object.entries(value).map(([key, member]) => [
                key,
                revive(member),
              ])
            )
          }
          let args = revive(packet.args)
          const processExec =
            packet.group === "processes" && packet.key === "exec"
          if (processExec) {
            const onOutput =
              packet.hasOutput === true
                ? (chunk, channel) => {
                    try {
                      send(handle, {
                        type: "hostOutput",
                        id: packet.id,
                        chunk,
                        channel,
                      })
                    } catch {
                      // The worker may exit while a host command is streaming.
                    }
                  }
                : undefined
            args = [{ ...args[0], signal, onOutput }]
          }
          if (packet.group === "secrets" && packet.key === "migrateGroupOnce") {
            check(packet.hasCallback === true, "缺少凭据迁移转换方法。")
            args = [
              {
                ...args[0],
                transform: (value) =>
                  request(
                    handle,
                    "capability-callback",
                    { id: packet.id, value },
                    signal
                  ),
              },
            ]
          }
          const receiver = packet.group === "host" ? caps : caps[packet.group]
          const invoke = async () => {
            if (packet.group === "observe") {
              if (packet.key === "stop") {
                await stopConsumer(args[0])
                return true
              }
              const [subId, topic, params, opts] = args
              check(
                typeof subId === "string" && subId.length > 0,
                "观察订阅标识无效。"
              )
              const previous = consumerObservations.get(subId)
              const record = {
                controller: new AbortController(),
                cancelled: false,
                subscription: undefined,
              }
              consumerObservations.set(subId, record)
              let subscription
              try {
                if (previous) await stopConsumer(subId, previous)
                record.controller.signal.throwIfAborted()
                subscription = await caps.observe(topic, params ?? {}, {
                  signal: record.controller.signal,
                  targetPluginId: opts?.targetPluginId,
                  onChange: (event) => {
                    if (record.cancelled) return
                    try {
                      send(handle, { type: "observeEvent", id: subId, event })
                    } catch {
                      void stopConsumer(subId, record).catch(() => {})
                      return
                    }
                    if (event.type === "closed") {
                      void stopConsumer(subId, record).catch(() => {})
                    }
                  },
                })
                if (
                  record.cancelled ||
                  closed ||
                  !handle.stdin?.writable ||
                  (processHandle && processHandle !== handle)
                ) {
                  await stopConsumer(subId, record)
                  await subscription.close()
                } else {
                  record.subscription = subscription
                }
              } catch (error) {
                await stopConsumer(subId, record)
                throw error
              }
              return {
                id: subscription.id,
                topic: subscription.topic,
                provider: subscription.provider,
                capability: subscription.capability,
              }
            }
            if (packet.group === "workbench") {
              if (packet.key === "close") return
              const supervisor = getWorkbench()
              if (packet.key === "connection") {
                const resolvedBaseUrl =
                  args[0] === true ? await supervisor.resolvedBaseUrl() : ""
                return {
                  running: !!resolvedBaseUrl || (await supervisor.isRunning()),
                  baseUrl: supervisor.baseUrl(),
                  resolvedBaseUrl,
                  headers: supervisor.requestHeaders?.() ?? {},
                }
              }
              if (packet.key === "status")
                return supervisor.baseOperations[packet.key].execute(
                  args[0] ?? {},
                  undefined,
                  signal
                )
              return supervisor[packet.key](...args)
            }
            if (packet.group === "desktop") {
              const panelHotkey =
                packet.key === "overlayPanel" &&
                ["hotkeys.enable", "hotkeys.disable"].includes(args[0])
              // Overlay shortcuts belong to the enabled provider, across worker restarts.
              if (panelHotkey && options.overlay) return
              if (desktopSwitches.has(packet.key) || panelHotkey) {
                const owner = workerSwitches.get(handle)
                check(owner && !owner.exited, "桌面插件进程已退出。")
                const key = panelHotkey ? "overlayHotkeys" : packet.key
                const enabled = panelHotkey
                  ? args[0] === "hotkeys.enable"
                  : args[0]
                check(typeof enabled === "boolean", "桌面开关参数无效。")
                const apply = panelHotkey
                  ? (value) =>
                      caps.overlayPanel(
                        value ? "hotkeys.enable" : "hotkeys.disable"
                      )
                  : caps[key]
                owner.switches.set(key, apply)
                return options.switchControl.setWorkerSwitch(
                  key,
                  owner,
                  enabled,
                  apply
                )
              }
              if (Object.hasOwn(desktopEvents, packet.key)) {
                const stop = caps[desktopCapabilityKey[packet.key]]((value) => {
                  try {
                    send(handle, {
                      type: "hostEvent",
                      group: desktopEvents[packet.key],
                      value,
                    })
                  } catch (error) {
                    if (
                      ["translationRequest", "screenPinHotkey"].includes(
                        desktopEvents[packet.key]
                      ) ||
                      (desktopEvents[packet.key] === "overlayAction" &&
                        ["pet.panel", "pet.shape"].includes(value?.action))
                    )
                      throw error
                    // Worker exited.
                  }
                })
                desktopSubscriptions.add(stop)
                return true
              }
              return caps[desktopCapabilityKey[packet.key]](...args)
            }
            if (packet.group === "processes") {
              if (packet.key === "stop")
                return services.get(args[0])?.child.stop()
              if (packet.key === "write") {
                const child = services.get(args[0])?.child
                check(child?.stdin?.writable, "受管子进程输入通道已关闭。")
                return child.write(args[1], signal)
              }
              if (packet.key === "supervise")
                return supervise(handle, args[0], signal)
              if (cleanup && runtime.closeExec)
                return runtime.processes.execForClose(args[0])
              if (args[0].onQuiesce === "keep")
                return runtime.processes.execForTask(args[0])
            }
            return receiver[packet.key](...args)
          }
          const value = await (original?.context
            ? withRequestContext(original.context, invoke)
            : invoke())
          const result =
            processExec && Buffer.isBuffer(value?.stdout)
              ? {
                  ...value,
                  stdout: undefined,
                  encodedStdout: value.stdout.toString("base64"),
                }
              : value
          send(handle, { type: "hostResult", id: packet.id, value: result })
        } catch (error) {
          try {
            send(handle, {
              type: "hostResult",
              id: packet.id,
              error: String(error.message || error).slice(0, 3000),
              processState: error.processState,
            })
          } catch {
            // The worker may exit before the host error is delivered.
          }
        }
      }
      const running = handleCall()
      hostWork.add(running)
      void running.finally(() => {
        hostWork.delete(running)
        hostCalls.delete(packet.id)
        scheduleIdle()
      })
    }
  }

  async function start() {
    check(!closed && !paused, "插件执行进程已经暂停或停止。")
    if (closing) await closing
    check(!closed && !paused, "插件执行进程已经暂停或停止。")
    if (processHandle) return processHandle
    if (booting) return booting
    status = "正在唤醒"
    const launch = async () => {
      try {
        const instance = await runtime.launchWorker({
          name: "plugin-app",
          binary: process.execPath,
          args: [worker],
          cwd: build.root,
          stdinMode: "pipe",
          onQuiesce: "stop",
          startupTimeoutMs: options.timeout,
          async ready(handle, signal) {
            const owner = options.switchControl?.createSwitchOwner(
              build.id,
              caps.generation
            )
            if (owner) workerSwitches.set(handle, owner)
            const releaseSwitches = () => {
              if (!owner) return
              owner.exited = true
              for (const [key, apply] of owner.switches) {
                void options.switchControl
                  .setWorkerSwitch(key, owner, false, apply)
                  .catch((error) => {
                    status = `桌面开关释放失败：${String(error.message || error)}`
                  })
              }
            }
            void handle.done.then(releaseSwitches, releaseSwitches)
            handle.stdin?.on("error", () => {})
            handle.onLine((line) => receive(handle, line))
            void handle.done.then(() =>
              failPending(
                operationError(
                  "result_unknown",
                  "插件子进程已退出，请核对操作结果。",
                  "none"
                )
              )
            )
            await bounded(
              request(
                handle,
                "activate",
                {
                  url: options.url,
                  pluginId: build.id,
                  configuration: caps.configuration,
                  generation: caps.generation,
                  directory: caps.directory,
                  operations: Object.keys(spec.operations),
                  grants: Object.fromEntries(
                    Object.entries(allowed)
                      .map(([group, methods]) => [
                        group,
                        [...methods].filter((method) =>
                          allowedForBuild(group, method)
                        ),
                      ])
                      .filter(([, methods]) => methods.length)
                  ),
                },
                signal
              ),
              options.timeout,
              "插件子进程激活超时。"
            )
          },
        })
        processHandle = instance
        status = "进程已就绪"
        void instance.done.finally(() => {
          if (processHandle !== instance) return
          processHandle = undefined
          releaseWorkerResources()
          if (!closed && !closing) status = "进程已退出，可重试"
        })
        return instance
      } catch (error) {
        releaseWorkerResources()
        status = "启动失败，可重试"
        throw error
      }
    }
    booting = launch().finally(() => {
      booting = undefined
    })
    return booting
  }

  function release() {
    if (closing) return closing
    clearTimeout(idle)
    const pending = (async () => {
      await booting?.catch(() => {})
      const instance = processHandle
      if (!instance) return
      try {
        await bounded(request(instance, "close"), spec.appCloseMs ?? 2000)
      } catch (error) {
        // A forced local stop cannot confirm external cleanup.
        if (runtime.closeExec)
          console.warn("插件退出清理未确认", build.id, error?.name)
      } finally {
        await instance.stop()
        await Promise.all(
          [...services.values()].map(({ child }) => child.stop())
        )
      }
      status = "按需启动"
    })()
    closing = pending.finally(() => {
      closing = undefined
    })
    return closing
  }

  const operations = Object.fromEntries(
    Object.entries(spec.operations).map(([name, definition]) => [
      name,
      {
        ...definition,
        ...(definition.action?.preflight && {
          async preflight(input, context, signal) {
            const handle = await start()
            const timeout = new AbortController()
            try {
              return await bounded(
                request(
                  handle,
                  "preflight",
                  { name, input, context },
                  AbortSignal.any([signal, timeout.signal])
                ),
                15000,
                "任务执行前检查超时。"
              )
            } finally {
              timeout.abort()
            }
          },
        }),
        async execute(input, context, signal) {
          const handle = await start()
          const timeout = new AbortController()
          const requestSignal = signal
            ? AbortSignal.any([signal, timeout.signal])
            : timeout.signal
          try {
            return await bounded(
              request(
                handle,
                "execute",
                { name, input, context },
                requestSignal,
                context?.onUpdate
              ),
              definition.timeoutMs ?? 60_000,
              "插件操作超时。"
            )
          } catch (error) {
            if (
              signal?.aborted &&
              !(
                context?.task &&
                ["task_not_started", "task_uncertain"].includes(
                  error.issue?.code
                )
              )
            )
              throw signal.reason
            if (error.message === "插件操作超时。") {
              timeout.abort(error)
              throw operationError(
                "result_unknown",
                "插件操作超时，请核对实际结果。",
                "none"
              )
            }
            throw error
          }
        },
      },
    ])
  )
  return {
    operations,
    sharedTools: (spec.piTools || [])
      .filter((tool) => isSharedCandidate(spec, tool))
      .map((tool) => ({
        name: tool.sharedName || tool.name,
        commands: tool.commands ?? [],
        disabledWhenReadOnly: tool.disabledWhenReadOnly === true,
        ...(tool.summaryCommands && {
          summarize({ phase, input, result }) {
            if (phase === "result")
              return JSON.stringify({
                isError: result?.isError === true,
                blocks: result?.content
                  ?.slice(0, 32)
                  .map((block) =>
                    block.type === "image"
                      ? { image: block.data?.length }
                      : { text: block.text?.length }
                  ),
              })
            const args = Array.isArray(input?.arguments) ? input.arguments : []
            const command = args.find(
              (arg) => !["-v", "--verbose", "--headed"].includes(arg)
            )
            const pair =
              typeof command === "string" &&
              command === args[0] &&
              typeof args[1] === "string"
                ? [command, args[1]].join(" ")
                : undefined
            return JSON.stringify({
              command: tool.summaryCommands.includes(pair)
                ? pair
                : tool.summaryCommands.includes(command)
                  ? command
                  : "unknown",
              argumentCount: args.length,
              headed: args.includes("--headed"),
              hasStdinText: typeof input?.stdinText === "string",
            })
          },
        }),
        description: tool.description,
        inputSchema: operations[tool.operation].input,
        shareable: true,
        annotations: {
          ...tool.annotations,
          readOnlyHint: tool.effect === "read",
        },
        execute: operations[tool.operation].execute,
      })),
    status: () => status,
    ...(spec.sessionHooks?.sharedShutdown && {
      async endSharedSession(identity) {
        if (!processHandle || closed || closing) return
        if (paused) throw new Error("共享会话等待后台恢复后释放。")
        await operations[spec.sessionHooks.sharedShutdown].execute(
          {},
          { source: "mcp", ...identity }
        )
      },
    }),
    ...(operations.captureTarget?.toolOnly === true && {
      async captureTarget(context, sessionId) {
        if (!processHandle || paused || closed) return null
        const signal = AbortSignal.timeout(500)
        const response = await bounded(
          request(
            processHandle,
            "execute",
            {
              name: "captureTarget",
              input: { sessionId },
              context,
            },
            signal
          ),
          550,
          "文件查看会话已变化。"
        )
        return response?.value ?? null
      },
    }),
    retainForTask(runId) {
      taskLeases++
      clearTimeout(idle)
      return async () => {
        try {
          const name = spec.sessionHooks?.taskShutdown
          // Do not wake a released worker just to dispose of a run.
          if (name && processHandle && !closed && !closing) {
            await bounded(
              request(
                processHandle,
                "execute",
                {
                  name,
                  input: {},
                  context: { task: { runId, phase: "shutdown" } },
                },
                AbortSignal.timeout(4500)
              ),
              5000,
              "任务资源释放超时。"
            )
          }
        } catch {
          status = "任务资源释放未确认，请检查插件状态。"
        } finally {
          taskLeases--
          scheduleIdle()
        }
      }
    },
    async observe(topic, params, { signal, emit }) {
      signal?.throwIfAborted()
      const handle = await start()
      signal?.throwIfAborted()
      const obsId = `pobs-${++sequence}`
      let stopped = false
      const stopObservation = () => {
        if (stopped) return
        stopped = true
        const current = providerObservations.get(obsId)
        if (!current) return
        providerObservations.delete(obsId)
        signal?.removeEventListener("abort", onAbort)
        try {
          if (processHandle === handle) {
            send(handle, { type: "observeStop", id: obsId })
          }
        } catch {
          // Worker may have already exited.
        }
        scheduleIdle()
      }
      const onAbort = () => stopObservation()
      providerObservations.set(obsId, { emit, signal, onAbort })
      signal?.addEventListener("abort", onAbort, { once: true })
      clearTimeout(idle)
      try {
        await bounded(
          request(
            handle,
            "observeStart",
            { id: obsId, topic, params: params ?? {} },
            signal
          ),
          15000,
          "启动观察订阅超时。"
        )
      } catch (error) {
        stopObservation()
        throw error
      }
      if (signal?.aborted) {
        stopObservation()
      }
      return stopObservation
    },
    workerSummary(pluginId) {
      if (!processHandle || closing) return
      const tasks =
        activity + taskSummary.filter((item) => !item.terminal).length
      return {
        pluginId,
        instance: processHandle.id,
        policy,
        tasks,
        busy: Boolean(
          paused ||
          taskLeases ||
          keepAlive ||
          tasks ||
          calls.size ||
          hostWork.size ||
          (options.overlay ? services.size : desktopSubscriptions.size) ||
          [...services.values()].some((service) => service.keep)
        ),
      }
    },
    async setPolicy(next) {
      policy = next
      if (policy === "startup") await start()
      scheduleIdle()
    },
    stopWorker(instance) {
      check(
        !closed && !paused && !closing && processHandle?.id === instance,
        "运行实例已变化，请刷新。"
      )
      return release()
    },
    async warm() {
      await start()
      scheduleIdle()
    },
    get blocksUpdate() {
      // 常驻监听在关闭旧进程时释放，更新仍需等正在处理的工作结束。
      return (
        taskLeases > 0 ||
        calls.size > 0 ||
        activity > 0 ||
        (keepAlive && policy !== "startup") ||
        hostWork.size > 0 ||
        [...services.values()].some((service) => service.blocksUpdate) ||
        taskSummary.some((item) => !item.terminal)
      )
    },
    async close() {
      closed = true
      await release()
      await releaseWorkbench()
    },
    taskSummary: () => taskSummary,
    async quiesce() {
      paused = true
      clearTimeout(idle)
      // Freeze stops the worker itself. Only restore a previously visible provider
      // once the host scope is active and can supervise its native process again.
      if (options.overlay && (processHandle || booting) && !closing) {
        restoreOverlay = true
        await release()
        return
      }
      if (processHandle) await bounded(request(processHandle, "quiesce"), 7000)
    },
    ...(options.overlay && {
      async restoreOverlay() {
        if (!restoreOverlay) return
        restoreOverlay = false
        await start()
        scheduleIdle()
      },
    }),
    async resume() {
      if (processHandle) await bounded(request(processHandle, "resume"), 7000)
      paused = false
      scheduleIdle()
    },
  }
}

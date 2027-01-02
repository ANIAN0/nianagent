import { AsyncLocalStorage } from "node:async_hooks"
import { Console } from "node:console"
import { createInterface } from "node:readline"
import { PassThrough } from "node:stream"
import { createPluginScope } from "./plugin-scope.mjs"
import { maskCredential } from "./plugin-storage.mjs"
import { createPluginTasks } from "./plugin-tasks.mjs"

const output = process.stdout
globalThis.console = new Console(process.stderr)
const scope = createPluginScope()
const requests = new Map()
const hostCalls = new Map()
const hostEvents = new Map()
const consumerObservers = new Map()
const providerObservers = new Map()
async function stopProvider(id, record) {
  if (!record) return
  if (providerObservers.get(id) === record) providerObservers.delete(id)
  record.controller.abort()
  if (!record.cleanup || record.cleaned) return
  record.cleaned = true
  await record.cleanup()
}

const hostProcesses = new Map()
const earlyExit = new Map()
const context = new AsyncLocalStorage()
const prefix = "moon-app/1 "
const send = (message) =>
  output.write(
    `${prefix}${JSON.stringify(message, (_key, value) => (value instanceof AbortSignal ? { $moonSignal: true } : value))}\n`
  )
let application
let taskOwner
let sequence = 0
let keepAlive = 0

function taskSignal(args) {
  for (const value of args) {
    if (value instanceof AbortSignal) return value
    if (value?.signal instanceof AbortSignal) return value.signal
  }
}

async function activate(options) {
  const proxy = (group, key, args) =>
    new Promise((resolve, reject) => {
      const id = String(++sequence)
      const signal = taskSignal(args)
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      const callback =
        group === "secrets" && key === "migrateGroupOnce"
          ? args[0]?.transform
          : undefined
      const processExec = group === "processes" && key === "exec"
      const onOutput = processExec && args[0]?.onOutput
      const cancel = () => send({ type: "hostCancel", id })
      signal?.addEventListener("abort", cancel, { once: true })
      const dispose = () => signal?.removeEventListener("abort", cancel)
      hostCalls.set(id, {
        resolve,
        reject,
        callback,
        dispose,
        processExec,
        onOutput,
      })
      try {
        send({
          type: "hostCall",
          id,
          group,
          key,
          args,
          hasCallback: typeof callback === "function",
          hasOutput: typeof onOutput === "function",
          requestId: context.getStore(),
        })
      } catch (error) {
        hostCalls.delete(id)
        dispose()
        reject(error)
      }
    })
  const grants = Object.fromEntries(
    Object.entries(options.grants).map(([group, methods]) => [
      group,
      Object.fromEntries(
        methods.map((method) => [
          method,
          (...args) => proxy(group, method, args),
        ])
      ),
    ])
  )
  const emit = (event, value) => send({ type: "event", event, value })
  taskOwner = createPluginTasks(
    options.pluginId,
    scope.scope,
    {
      execForTask: (settings) => proxy("processes", "exec", [settings]),
    },
    (event, value) => {
      emit(event, value)
      send({ type: "taskSummary", value: taskOwner.summary() })
    }
  )
  const wrapProcess = (description, stop, write) => {
    const streams = { stdout: new PassThrough(), stderr: new PassThrough() }
    const { promise: done, resolve } = Promise.withResolvers()
    let state = description.state
    const item = {
      streams,
      finish(packet) {
        state = packet.state
        streams.stdout.end()
        streams.stderr.end()
        hostProcesses.delete(description.id)
        resolve(packet.result)
      },
    }
    hostProcesses.set(description.id, item)
    if (earlyExit.has(description.id)) {
      item.finish(earlyExit.get(description.id))
      earlyExit.delete(description.id)
    }
    return {
      id: description.id,
      pid: description.pid,
      get state() {
        return state
      },
      ...streams,
      done,
      stop,
      write,
    }
  }
  const launch = grants.processes?.supervise
  if (launch)
    grants.processes.supervise = async (spec) => {
      if (
        typeof spec.ready === "function" ||
        typeof spec.gracefulStop === "function"
      )
        throw new Error("按需应用的常驻程序应通过宿主状态执行就绪和停止流程。")
      const description = await launch(spec)
      return wrapProcess(
        description,
        () => grants.processes.stop(description.id),
        (text) => grants.processes.write(description.id, text)
      )
    }
  const workbenchFactory = grants.workbench
    ? (operationsSpec) => {
        let cachedBaseUrl = ""
        let cachedHeaders = {}
        const refresh = async (resolveOnly = false) => {
          const info = await grants.workbench.connection(resolveOnly)
          cachedBaseUrl = info.baseUrl
          cachedHeaders = info.headers || {}
          return info
        }
        return {
          isRunning: async () => (await refresh()).running,
          baseUrl: () => cachedBaseUrl,
          requestHeaders: () => cachedHeaders,
          resolvedBaseUrl: async () => (await refresh(true)).resolvedBaseUrl,
          baseOperations: {
            status: {
              ...operationsSpec?.status,
              execute: (input) => grants.workbench.status(input),
            },
          },
          statusText: () => "共享工作台",
          quiesce: () => grants.workbench.quiesce(),
          resume: () => grants.workbench.resume(),
          close: () => grants.workbench.close(),
        }
      }
    : undefined
  const subscribeHostEvent = (group, subscribeCall) => (listener) => {
    let set = hostEvents.get(group)
    if (!set) {
      set = new Set()
      hostEvents.set(group, set)
      void subscribeCall().catch(() => {})
    }
    set.add(listener)
    return () => set.delete(listener)
  }
  const desktopCapabilities = grants.desktop
    ? {
        ...(grants.desktop.setTranslationEnabled
          ? { setTranslationEnabled: grants.desktop.setTranslationEnabled }
          : {}),
        ...(grants.desktop.subscribeTranslationRequest
          ? {
              onTranslationRequest: (handler, options = {}) => {
                const sub = subscribeHostEvent(
                  "translationRequest",
                  grants.desktop.subscribeTranslationRequest
                )
                return sub((request) => {
                  if (request.sourceKind === "cancel" && !options.capturePlan)
                    return
                  void Promise.resolve()
                    .then(() =>
                      request.sourceKind === "capturePlan" &&
                      !options.capturePlan
                        ? { captureMode: "both" }
                        : handler(request)
                    )
                    .then(
                      (translated) =>
                        grants.desktop.replyTranslation?.(request.id, {
                          captureMode: translated?.captureMode,
                          revision: translated?.revision,
                          translated:
                            typeof translated === "string"
                              ? translated
                              : String(translated?.translated ?? ""),
                          channel:
                            translated && typeof translated === "object"
                              ? String(translated.channel ?? "")
                              : "",
                          langLabel:
                            translated && typeof translated === "object"
                              ? String(translated.langLabel ?? "")
                              : "",
                          sourceText:
                            translated && typeof translated === "object"
                              ? String(translated.sourceText ?? "")
                              : "",
                        }),
                      (error) =>
                        grants.desktop.replyTranslation?.(request.id, {
                          error:
                            error instanceof Error
                              ? error.message
                              : String(error),
                        })
                    )
                    .catch(() => {})
                })
              },
            }
          : {}),
        ...(grants.desktop.setScreenPinHotkeysEnabled
          ? {
              setScreenPinHotkeysEnabled:
                grants.desktop.setScreenPinHotkeysEnabled,
            }
          : {}),
        ...(grants.desktop.subscribeScreenPinHotkey
          ? {
              onScreenPinHotkey: subscribeHostEvent(
                "screenPinHotkey",
                grants.desktop.subscribeScreenPinHotkey
              ),
            }
          : {}),
        ...(grants.desktop.subscribeOverlayAction
          ? {
              onOverlayAction: subscribeHostEvent(
                "overlayAction",
                grants.desktop.subscribeOverlayAction
              ),
            }
          : {}),
        ...(grants.desktop.agentActivitySummary
          ? { agentActivitySummary: grants.desktop.agentActivitySummary }
          : {}),
        ...(grants.desktop.subscribeAgentRunFinished
          ? {
              onAgentRunFinished: subscribeHostEvent(
                "agentRunFinished",
                grants.desktop.subscribeAgentRunFinished
              ),
            }
          : {}),
        ...(grants.desktop.subscribeAgentActivity
          ? {
              onAgentActivityChange: subscribeHostEvent(
                "agentActivity",
                grants.desktop.subscribeAgentActivity
              ),
            }
          : {}),
        ...(grants.desktop.overlayPanel
          ? { overlayPanel: grants.desktop.overlayPanel }
          : {}),
        ...(grants.desktop.workbenchSessionUrl
          ? { workbenchSessionUrl: grants.desktop.workbenchSessionUrl }
          : {}),
      }
    : {}
  const observeCapability = grants.observe
    ? async (topic, params = {}, options = {}) => {
        if (typeof options?.onChange !== "function") {
          throw new TypeError("host.observe 需要提供 onChange 回调。")
        }
        options.signal?.throwIfAborted()
        const localId = `cobs-${++sequence}`
        let closedSub = false
        const close = async () => {
          if (closedSub) return
          closedSub = true
          const entry = consumerObservers.get(localId)
          consumerObservers.delete(localId)
          entry?.dispose?.()
          await grants.observe.stop(localId).catch(() => {})
        }
        const onAbort = () => {
          void close()
        }
        options.signal?.addEventListener("abort", onAbort, { once: true })
        consumerObservers.set(localId, {
          onChange: options.onChange,
          dispose: () => options.signal?.removeEventListener("abort", onAbort),
        })
        try {
          const meta = await grants.observe.start(
            localId,
            topic,
            params ?? {},
            {
              targetPluginId: options.targetPluginId,
            }
          )
          if (closedSub || options.signal?.aborted) {
            await close()
          }
          return {
            ...meta,
            close,
          }
        } catch (error) {
          consumerObservers.delete(localId)
          options.signal?.removeEventListener("abort", onAbort)
          throw error
        }
      }
    : undefined
  const module = await import(options.url)
  const {
    host,
    desktop: _desktop,
    workbench: _workbench,
    observe: _observe,
    ...groups
  } = grants
  application = await module.activate({
    ...groups,
    features: options.features,
    ...desktopCapabilities,
    ...(workbenchFactory ? { workbench: workbenchFactory } : {}),
    ...(observeCapability ? { observe: observeCapability } : {}),
    ...(host && { dispatch: host.dispatch }),
    ...(grants.secrets && {
      secrets: { ...grants.secrets, mask: maskCredential },
    }),
    configuration: options.configuration,
    generation: options.generation,
    directory: options.directory,
    scope: scope.scope,
    tasks: taskOwner.tasks,
    emit,
    reportActivity(count) {
      if (Number.isSafeInteger(count) && count >= 0)
        send({ type: "activity", value: count })
    },
    keepAlive() {
      let active = true
      if (++keepAlive === 1) send({ type: "keepAlive", value: true })
      return () => {
        if (!active) return
        active = false
        if (--keepAlive === 0) send({ type: "keepAlive", value: false })
      }
    },
  })
  if (typeof application?.close !== "function")
    throw new Error("插件后台缺少 close() 方法。")
  const missing = options.operations.find(
    (name) => typeof application.operations?.[name]?.execute !== "function"
  )
  if (missing) throw new Error(`插件后台未实现清单中的操作：${missing}。`)
}

const input = createInterface({ input: process.stdin })
input.on("line", (line) => {
  if (!line.startsWith(prefix)) return
  const packet = JSON.parse(line.slice(prefix.length))
  if (packet.type === "processData") {
    const stream = hostProcesses.get(packet.id)?.streams?.[packet.channel]
    if (stream && stream.readableLength < 1024 * 1024)
      stream.write(Buffer.from(packet.data, "base64"))
  } else if (packet.type === "processExit") {
    const record = hostProcesses.get(packet.id)
    if (record) record.finish(packet)
    else {
      earlyExit.set(packet.id, packet)
      if (earlyExit.size > 128) earlyExit.delete(earlyExit.keys().next().value)
    }
  } else if (packet.type === "hostResult") {
    const call = hostCalls.get(packet.id)
    hostCalls.delete(packet.id)
    call?.dispose()
    if (packet.error)
      call?.reject(
        Object.assign(new Error(packet.error), {
          processState: packet.processState,
        })
      )
    else {
      const value = packet.value
      if (call?.processExec && typeof value?.encodedStdout === "string") {
        value.stdout = Buffer.from(value.encodedStdout, "base64")
        delete value.encodedStdout
      }
      call?.resolve(value)
    }
  } else if (packet.type === "hostEvent") {
    for (const listener of hostEvents.get(packet.group) || []) {
      try {
        listener(packet.value)
      } catch {
        // Event listener errors cannot crash the worker loop.
      }
    }
  } else if (packet.type === "observeEvent") {
    const entry = consumerObservers.get(packet.id)
    if (entry) {
      try {
        entry.onChange(packet.event)
      } catch {
        // Consumer listener errors cannot crash the worker loop.
      }
      if (packet.event?.type === "closed") {
        consumerObservers.delete(packet.id)
        entry.dispose?.()
      }
    }
  } else if (packet.type === "observeStop") {
    void stopProvider(packet.id, providerObservers.get(packet.id)).catch(
      () => {}
    )
  } else if (packet.type === "hostOutput") {
    try {
      hostCalls.get(packet.id)?.onOutput?.(packet.chunk, packet.channel)
    } catch {
      // Output observers cannot settle the underlying host call.
    }
  } else if (packet.type === "cancel") {
    requests.get(packet.id)?.abort()
  } else if (packet.type === "request") {
    const controller = new AbortController()
    requests.set(packet.id, controller)
    void context.run(packet.id, async () => {
      try {
        let value
        if (packet.method === "capability-callback") {
          const callback = hostCalls.get(packet.value.id)?.callback
          if (typeof callback !== "function")
            throw new Error("宿主回调已经释放。")
          value = await callback(packet.value.value)
        } else if (packet.method === "activate") await activate(packet.value)
        else if (packet.method === "observeStart") {
          const { id: obsId, topic, params } = packet.value
          if (typeof application?.observe !== "function") {
            throw new Error("插件后台未实现 observe() 接口。")
          }
          const obsController = new AbortController()
          const record = {
            controller: obsController,
            cleanup: undefined,
            cleaned: false,
          }
          providerObservers.set(obsId, record)
          try {
            const cleanup = await application.observe(topic, params ?? {}, {
              signal: obsController.signal,
              emit: (event) => {
                if (
                  obsController.signal.aborted ||
                  !providerObservers.has(obsId)
                )
                  return
                send({ type: "observeEmit", id: obsId, event })
              },
            })
            if (typeof cleanup === "function") record.cleanup = cleanup
            if (obsController.signal.aborted || !providerObservers.has(obsId)) {
              await stopProvider(obsId, record)
            }
          } catch (error) {
            await stopProvider(obsId, record)
            throw error
          }
          value = true
        } else if (packet.method === "close") {
          for (const [obsId, obs] of providerObservers) {
            await stopProvider(obsId, obs).catch(() => {})
          }
          for (const [id, item] of requests) if (id !== packet.id) item.abort()
          scope.transition("closing")
          await taskOwner?.stop(true)
          await application?.close()
          await scope.run("dispose")
        } else if (packet.method === "quiesce") {
          for (const [obsId, obs] of providerObservers) {
            await stopProvider(obsId, obs).catch(() => {})
          }
          scope.transition("freezing")
          await application?.quiesce?.()
          await scope.run("quiesce")
          await taskOwner?.stop(false)
          scope.transition("frozen")
        } else if (packet.method === "resume") {
          scope.transition("resuming")
          await scope.run("resume")
          await application?.resume?.()
          scope.transition("active")
        } else if (
          packet.method === "execute" ||
          packet.method === "preflight"
        ) {
          const { name, input, context } = packet.value
          if (
            packet.method === "preflight" &&
            typeof application.operations[name].preflight !== "function"
          )
            throw new Error("插件缺少已声明的执行前检查。")
          value = await application.operations[name][packet.method](
            input,
            {
              ...context,
              signal: controller.signal,
              onUpdate: (progress) =>
                send({ type: "progress", id: packet.id, value: progress }),
            },
            controller.signal
          )
        }
        send({ type: "response", id: packet.id, value })
      } catch (error) {
        send({
          type: "response",
          id: packet.id,
          error: String(error?.message || error).slice(0, 3000),
          ...(error?.name === "MoonOperationError" && error.issue
            ? {
                issue: {
                  code: error.issue.code,
                  summary: error.issue.summary,
                  recovery: error.issue.recovery,
                  details: error.issue.details,
                },
              }
            : {}),
        })
      } finally {
        requests.delete(packet.id)
      }
    })
  }
})
input.on("close", () => process.exit(0))

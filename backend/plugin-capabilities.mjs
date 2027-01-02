import { negotiatedFeatures } from "./plugin-contract.mjs"
import { bounded, createPluginScope, settle } from "./plugin-scope.mjs"
import { createPluginProcesses } from "./plugin-processes.mjs"
import { createPluginTasks } from "./plugin-tasks.mjs"
import { createPluginStorage } from "./plugin-storage.mjs"
import { check } from "./plugin-primitives.mjs"

export const capabilityPolicy = Object.freeze({
  storage: ["backend", "standard"],
  secrets: ["backend", "standard"],
  processes: ["backend", "standard"],
  "processes.closeExec": ["backend", "privileged"],
  "projects.read": ["backend", "standard"],
  "projects.write": ["backend", "privileged"],
  capabilities: ["backend", "standard"],
  "workspaces.pickDirectory": ["backend", "standard"],
  materials: ["backend", "standard"],
  "mcp.manage": ["backend", "privileged"],
  "workbench.host": ["backend", "privileged"],
  "diagnostics.write": ["backend", "standard"],
  "desktop.translation": ["backend", "privileged"],
  "desktop.screenPin": ["backend", "privileged"],
  "desktop.petOverlay": ["backend", "privileged"],
  "web.files": ["web", "standard"],
  "web.runtimeSnapshot": ["web", "privileged"],
})

export function deniedPluginCapabilities(capabilities) {
  const declared = new Set(capabilities?.backend)
  return [
    ...new Set(
      ["backend", "web"].flatMap((layer) =>
        (capabilities?.[layer] ?? []).filter(
          (name) =>
            !Object.hasOwn(capabilityPolicy, name) ||
            capabilityPolicy[name][0] !== layer ||
            (name === "processes.closeExec" && !declared.has("processes"))
        )
      )
    ),
  ]
}

export function createPluginRuntime(entry, common, privileged) {
  const lifecycle = createPluginScope()
  const { scope } = lifecycle
  const processes = createPluginProcesses(entry.id, scope)
  const tasks = createPluginTasks(entry.id, scope, processes, common.emit)
  const declared = new Set(entry.manifest?.capabilities?.backend)
  const has = (name) => declared.has(name)
  const interPluginCall = new Set(entry.manifest?.capabilities?.interPluginCall)
  const consumes = new Set(entry.manifest?.capabilities?.consumes)
  const { directory, configuration, generation, emit } = common
  const storage = createPluginStorage(directory)
  const capabilities = {
    features: negotiatedFeatures(entry.manifest),
    directory,
    configuration,
    generation,
    emit,
    scope,
    tasks: tasks.tasks,
    ...(has("processes") && { processes: processes.processes }),
    ...(has("storage") && { storage: storage.storage }),
    ...(has("secrets") && { secrets: storage.secrets }),
    ...(has("projects.read") || has("projects.write")
      ? {
          projects: {
            ...(has("projects.read") && { list: privileged.projects.list }),
            ...(has("projects.write") && {
              register: privileged.projects.register,
              unregister: privileged.projects.unregister,
              relocate: privileged.projects.relocate,
              updateMetadata: privileged.projects.updateMetadata,
            }),
          },
        }
      : {}),
    ...((consumes.size > 0 || has("capabilities")) && common.capabilityRegistry
      ? {
          capabilities: {
            providers: (capability, options) =>
              common.capabilityRegistry.providers(capability, {
                includeInactive: options?.includeInactive === true,
              }),
            defaultProvider: (capability, options) =>
              common.capabilityRegistry.defaultProvider(capability, {
                includeInactive: options?.includeInactive === true,
              }),
          },
          intents: {
            dispatch: (intent, signal) =>
              common.intentRouter.dispatch(
                { ...intent, callerId: entry.id },
                signal
              ),
          },
          resources: {
            resolve: (ref, options, signal) =>
              common.resourceResolver.resolve(
                ref,
                { ...options, callerId: entry.id },
                signal
              ),
            resolveMany: (refs, options, signal) =>
              common.resourceResolver.resolveMany(
                refs,
                { ...options, callerId: entry.id },
                signal
              ),
          },
          ...(common.pluginObserver
            ? {
                observe: (topic, params, options) =>
                  common.pluginObserver.observe(
                    entry.id,
                    topic,
                    params,
                    options
                  ),
              }
            : {}),
        }
      : {}),
    ...(has("mcp.manage") && { mcp: privileged.mcp }),
    ...(has("workspaces.pickDirectory") && {
      workspaces: { pickDirectory: common.workspaces?.pickDirectory },
    }),
    ...(has("materials") && { materials: common.materials }),
    ...(has("workbench.host") && { workbench: privileged.workbench }),
    ...(has("diagnostics.write") && { diagnostics: privileged.diagnostics }),
    ...(has("desktop.translation") && {
      setTranslationEnabled: privileged.setTranslationEnabled,
      onTranslationRequest: privileged.onTranslationRequest,
      replyTranslation: privileged.replyTranslation,
    }),
    ...(has("desktop.screenPin") && {
      setScreenPinHotkeysEnabled: privileged.setScreenPinHotkeysEnabled,
      onScreenPinHotkey: privileged.onScreenPinHotkey,
    }),
    ...(has("desktop.petOverlay") && {
      onOverlayAction: privileged.onOverlayAction,
      agentActivitySummary: privileged.agentActivitySummary,
      onAgentRunFinished: privileged.onAgentRunFinished,
      onAgentActivityChange: privileged.onAgentActivityChange,
      overlayPanel: privileged.overlayPanel,
      workbenchSessionUrl: privileged.workbenchSessionUrl,
    }),
    ...(interPluginCall.size > 0 && {
      dispatch(operation, input, signal) {
        check(
          operation === "pluginCall" && interPluginCall.has(input?.id),
          "插件间调用目标未在清单中声明。"
        )
        return common.dispatch(operation, input, signal)
      },
    }),
  }
  let closing
  return {
    capabilities,
    closeExec: has("processes.closeExec"),
    launchWorker: processes.processes.supervise,
    processes,
    tasks,
    scope,
    beginFreeze() {
      if (!scope.isClosed()) lifecycle.transition("freezing")
    },
    async freeze(application) {
      if (scope.isClosed()) return
      await bounded(
        settle(
          [() => application?.quiesce?.(), () => lifecycle.run("quiesce")],
          "插件维护准备失败。"
        )
      )
      // Keep the worker channel and children alive until quiesce acknowledges its flush.
      await bounded(
        settle(
          [() => tasks.stop(false), () => processes.stop(false)],
          "插件后台暂停失败。"
        )
      )
    },
    finishFreeze() {
      if (!scope.isClosed()) lifecycle.transition("frozen")
    },
    async resume(application) {
      if (scope.isClosed() || scope.phase === "active") return
      lifecycle.transition("resuming")
      try {
        await processes.resume()
        await lifecycle.run("resume")
        await application?.resume?.()
        if (!scope.isClosed()) lifecycle.transition("active")
      } catch (error) {
        if (!scope.isClosed()) lifecycle.transition("frozen")
        throw error
      }
    },
    beginClose() {
      if (!scope.isClosed()) lifecycle.transition("closing")
    },
    close(applicationClose) {
      if (closing) return closing
      this.beginClose()
      closing = (async () => {
        const errors = []
        for (const [action, ms] of [
          [
            applicationClose,
            Math.max(5100, (entry.manifest?.appCloseMs ?? 0) + 1100),
          ],
          [() => lifecycle.run("dispose"), 1500],
          [
            () =>
              settle(
                [() => tasks.stop(true), () => processes.stop(true)],
                "插件后台释放失败。"
              ),
            5000,
          ],
        ]) {
          try {
            await bounded(Promise.resolve().then(action), ms)
          } catch (error) {
            errors.push(error)
          }
        }
        if (errors.length)
          throw new AggregateError(errors, "插件资源释放未确认。", {
            cause: errors[0],
          })
        lifecycle.transition("closed")
      })().catch((error) => {
        closing = undefined
        throw error
      })
      return closing
    },
  }
}

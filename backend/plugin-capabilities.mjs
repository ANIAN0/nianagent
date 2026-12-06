import { bounded, createPluginScope, settle } from "./plugin-scope.mjs"
import { createPluginProcesses } from "./plugin-processes.mjs"
import { createPluginTasks } from "./plugin-tasks.mjs"
import { createPluginStorage } from "./plugin-storage.mjs"

const closeExecGrants = new Set(["desktop-control", "android-control"])

export function createPluginRuntime(entry, common, privileged) {
  const lifecycle = createPluginScope()
  const { scope } = lifecycle
  const processes = createPluginProcesses(entry.id, scope)
  const tasks = createPluginTasks(entry.id, scope, processes, common.emit)
  const capabilities = {
    ...common,
    scope,
    processes: processes.processes,
    tasks: tasks.tasks,
    ...createPluginStorage(common.directory),
  }
  if (entry.id === "project-manager") {
    capabilities.projects = privileged.projects
    capabilities.mcp = privileged.mcp
  }
  if (entry.manifest?.workbenchModule && privileged.workbench) {
    capabilities.workbench = privileged.workbench
    if (privileged.diagnostics)
      capabilities.diagnostics = privileged.diagnostics
  }
  const desktop = entry.manifest?.desktopCapabilities
  if (Array.isArray(desktop)) {
    if (desktop.includes("translation") && privileged.setTranslationEnabled)
      capabilities.setTranslationEnabled = privileged.setTranslationEnabled
    if (desktop.includes("screenPin")) {
      if (privileged.setScreenPinHotkeysEnabled)
        capabilities.setScreenPinHotkeysEnabled =
          privileged.setScreenPinHotkeysEnabled
      if (privileged.onScreenPinHotkey)
        capabilities.onScreenPinHotkey = privileged.onScreenPinHotkey
    }
    if (entry.id === "resource-monitor" && desktop.includes("petOverlay")) {
      if (privileged.onOverlayAction)
        capabilities.onOverlayAction = privileged.onOverlayAction
      if (privileged.agentActivitySummary)
        capabilities.agentActivitySummary = privileged.agentActivitySummary
      if (privileged.onAgentRunFinished)
        capabilities.onAgentRunFinished = privileged.onAgentRunFinished
      if (privileged.onAgentActivityChange)
        capabilities.onAgentActivityChange = privileged.onAgentActivityChange
      if (privileged.overlayPanel)
        capabilities.overlayPanel = privileged.overlayPanel
      if (privileged.workbenchSessionUrl)
        capabilities.workbenchSessionUrl = privileged.workbenchSessionUrl
    }
  }
  let closing
  return {
    capabilities,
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
          [
            () => application?.quiesce?.(),
            () => lifecycle.run("quiesce"),
            () => tasks.stop(false),
            () => processes.stop(false),
          ],
          "插件维护准备失败。"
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
            () =>
              entry.sourceKind === "bundled" && closeExecGrants.has(entry.id)
                ? processes.releasing(applicationClose)
                : applicationClose(),
            5100,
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

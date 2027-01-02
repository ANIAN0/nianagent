import { useEffect, useSyncExternalStore } from "react"
import type { NavigationTarget } from "@moon/plugin-sdk"
import {
  parsePluginOpenResult,
  type PluginOpenResult,
} from "@moon/plugin-sdk/page-open"
import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { notifyToast } from "@/components/ui/notification-toast"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall, RpcTransportError } from "@/lib/rpc/client"
import { profileLocalStorage } from "@/lib/rpc/profile-storage"
import { isRemoteWeb, subscribeRemoteReady } from "@/lib/rpc/remote-transport"
import type {
  PluginDescriptor,
  PluginPackageTask,
  RpcRequests,
  RpcResults,
} from "@/contracts/rpc.generated"
import {
  callPlugin,
  isPluginEvent,
  publishPluginEvent,
  subscribeRemotePluginState,
} from "./plugin-service"
import {
  draftChanged,
  reconcileDrafts,
  taskLabel,
  type ConfigurationDraft,
} from "./plugin-settings-state"
import {
  loadPluginWeb,
  openLocalPluginUrl,
  openPluginUrl,
  pluginWebGeneration,
  pluginWebKey,
  type PluginWebEntry,
} from "./plugin-web"

export type PluginTab = "installed" | "market" | "developer"
export type StatusFilter = "all" | "enabled" | "issue" | "pending"
export type PluginRoute =
  | "overview"
  | { kind: "config"; pluginId: string }
  | { kind: "workspace"; pluginId: string; pageId: string }

export type ActionKind =
  | "configure"
  | "openWorkbench"
  | "openApplication"
  | "openLocal"
  | "install"
  | "update"
  | "remove"
  | "cancel"
  | "build"
  | "workbenchService"

type DraftGuard = {
  pluginId: string
  proceed: (draft?: ConfigurationDraft) => void | Promise<void>
  toggling: boolean
}

function byId<T>(values?: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null), values)
}

const DEVELOPER_MODE_KEY = "moon.plugins.developerMode.v1"

function readDeveloperMode() {
  if (typeof window === "undefined" || isRemoteWeb()) return false
  try {
    return profileLocalStorage.getItem(DEVELOPER_MODE_KEY) === "true"
  } catch {
    return false
  }
}

function writeDeveloperMode(enabled: boolean) {
  if (typeof window === "undefined" || isRemoteWeb()) return
  try {
    if (enabled) profileLocalStorage.setItem(DEVELOPER_MODE_KEY, "true")
    else profileLocalStorage.removeItem(DEVELOPER_MODE_KEY)
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

const initialState = {
  entries: [] as PluginWebEntry[],
  pluginsById: byId<PluginDescriptor>(),
  webModules: byId<PluginWebEntry>(),
  webGeneration: byId<number>(),
  ready: false,
  configCorrupted: false,
  readError: "",
  lifecycleError: "",
  catalogRevision: 0,
  pendingByPluginId: byId<ActionKind>(),
  tasks: byId<PluginPackageTask>(),
  tab: "installed" as PluginTab,
  route: "overview" as PluginRoute,
  query: "",
  statusFilter: "all" as StatusFilter,
  marketQuery: "",
  marketCatalog: undefined as RpcResults["pluginPublishedCatalog"] | undefined,
  marketInstall: null as RpcResults["pluginPublishedInstallStatus"],
  marketInstallError: "",
  marketLoading: false,
  marketError: "",
  developerMode: readDeveloperMode(),
  draftsByPluginId: byId<ConfigurationDraft>(),
  navigationTarget: undefined as NavigationTarget | undefined,
  draftGuard: undefined as DraftGuard | undefined,
}
type State = typeof initialState
type PluginNotification =
  | "plugins-changed"
  | { type: "plugin-updated"; plugin: PluginDescriptor }
  | { type: "plugin-removed"; pluginId: string }
  | { type: "plugin-task"; plugin: PluginDescriptor; task: PluginPackageTask }
  | import("./plugin-service").PluginHostEvent

let snapshot: State = initialState
const listeners = new Set<() => void>()
const lifetime = new AbortController()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const update = (patch: Partial<State>) => {
  if (lifetime.signal.aborted) return
  snapshot = { ...snapshot, ...patch }
  listeners.forEach((listener) => listener())
}
const getSnapshot = () => snapshot
export function usePluginStore<T>(select: (state: State) => T): T {
  useEffect(() => {
    startPluginStore()
  }, [])
  return useSyncExternalStore(subscribe, () => select(getSnapshot()))
}

let started: Promise<void> | undefined
let unlisten: (() => void) | undefined
let stopRemote: (() => void) | undefined
let queue = Promise.resolve()
let reading: Promise<void> | undefined
let invalidated = false

function enqueue(action: () => Promise<void>) {
  const next = queue.then(async () => {
    lifetime.signal.throwIfAborted()
    await action()
  })
  queue = next.catch(() => {})
  return next
}

async function reconcile(
  plugins: PluginDescriptor[],
  patch: Partial<State> = {},
  updatedId?: string
) {
  const previous = snapshot.webModules
  const entries = await Promise.all(
    plugins.map(async (plugin) => {
      const entry = Object.hasOwn(previous, plugin.id)
        ? previous[plugin.id]
        : undefined
      if (
        entry &&
        pluginWebKey(entry.descriptor) === pluginWebKey(plugin) &&
        (!entry.error || (updatedId !== undefined && updatedId !== plugin.id))
      ) {
        entry.updateGeneration?.(plugin.generation)
        return JSON.stringify(entry.descriptor) === JSON.stringify(plugin)
          ? entry
          : { ...entry, descriptor: plugin }
      }
      return plugin.state === "active" &&
        plugin.webEntry &&
        (!isRemoteWeb() || plugin.contributions.some((item) => item.remote))
        ? loadPluginWeb(plugin, {
            read(id) {
              const current = getPluginDescriptor(id)
              return id === plugin.id &&
                (!current || current.generation < plugin.generation)
                ? plugin
                : current
            },
            configure: (input, signal) => configurePlugin(input, signal, false),
            subscribe: subscribePluginDescriptor,
            refresh: invalidatePlugins,
          })
        : { descriptor: plugin }
    })
  )
  const next = byId(
    Object.fromEntries(entries.map((entry) => [entry.descriptor.id, entry]))
  )
  const failures: string[] = []
  for (const entry of Object.values(previous)) {
    if (entry.dispose && next[entry.descriptor.id]?.dispose !== entry.dispose) {
      try {
        entry.dispose()
      } catch {
        failures.push(entry.descriptor.id)
      }
    }
  }
  if (lifetime.signal.aborted) {
    for (const entry of entries)
      if (previous[entry.descriptor.id]?.dispose !== entry.dispose)
        entry.dispose?.()
    return
  }
  const changed =
    entries.length !== snapshot.entries.length ||
    entries.some((entry, index) => entry !== snapshot.entries[index])
  if (changed) {
    const ordered = entries.map((entry) => entry.descriptor)
    Object.assign(patch, {
      entries,
      pluginsById: byId(
        Object.fromEntries(ordered.map((plugin) => [plugin.id, plugin]))
      ),
      webModules: next,
      webGeneration: byId(
        Object.fromEntries(
          ordered.map((plugin) => [plugin.id, pluginWebGeneration(plugin)])
        )
      ),
      draftsByPluginId: reconcileDrafts(ordered, snapshot.draftsByPluginId),
    })
    const { route } = snapshot
    if (route !== "overview" && !Object.hasOwn(next, route.pluginId)) {
      patch.route = "overview"
      patch.navigationTarget = undefined
    }
  }
  if (failures.length)
    patch.lifecycleError = `插件卸载未完成：${failures.join("、")}。请重新启动 moon。`
  if (Object.keys(patch).length) update(patch)
}

function readPlugins() {
  return enqueue(async () => {
    try {
      const { plugins, configCorrupted, builds } = await rpcCall(
        "pluginList",
        {},
        lifetime.signal
      )
      for (const { id, task } of builds) {
        if (buildWatches.has(id) || snapshot.pendingByPluginId[id]) continue
        if (taskLabel(task)) {
          void resolveBuild(id, task)
            .then((plugin) => applyPlugin(plugin))
            .catch((error) => {
              if (error instanceof RpcTransportError)
                update({ readError: "无法读取构建进度，请刷新插件列表。" })
            })
        } else recordTask(id, task)
      }
      await reconcile(plugins, {
        ready: true,
        configCorrupted,
        readError: "",
        catalogRevision: snapshot.catalogRevision + 1,
      })
    } catch (error) {
      update({
        readError: feedbackFromError(error, "插件状态读取失败，请重新读取。")
          .message,
      })
      throw error
    }
  })
}

export function refreshPlugins() {
  if (reading) return reading
  reading = readPlugins().finally(() => {
    reading = undefined
    if (invalidated) {
      invalidated = false
      invalidatePlugins()
    }
  })
  return reading
}

export function refreshBrowserPlugins() {
  if (!isTauri()) invalidatePlugins()
}

export async function refreshPluginMarket() {
  if (snapshot.marketLoading) return
  update({ marketLoading: true, marketError: "" })
  try {
    const marketCatalog = await rpcCall(
      "pluginPublishedCatalog",
      {},
      lifetime.signal
    )
    update({ marketCatalog })
  } catch (error) {
    update({
      marketError: feedbackFromError(error, "无法读取官方插件目录，请重试。")
        .message,
    })
  } finally {
    update({ marketLoading: false })
  }
}

export function invalidatePlugins() {
  if (reading) invalidated = true
  else void refreshPlugins().catch(() => {})
}

export function startPluginStore() {
  started ??= (async () => {
    if (isTauri()) {
      try {
        const stop = await listen<PluginNotification>(
          "moon://plugins-state",
          ({ payload }) => {
            if (isPluginEvent(payload)) publishPluginEvent(payload)
            else if (
              typeof payload === "object" &&
              payload?.type === "plugin-updated"
            )
              void applyPlugin(payload.plugin)
            else if (
              typeof payload === "object" &&
              payload?.type === "plugin-removed"
            )
              void removePlugin(payload.pluginId)
            else if (
              typeof payload === "object" &&
              payload?.type === "plugin-task"
            )
              void applyPlugin(payload.plugin, payload.task)
            else if (payload === "plugins-changed") invalidatePlugins()
          }
        )
        if (lifetime.signal.aborted) stop()
        else unlisten = stop
      } catch (error) {
        update({
          lifecycleError: feedbackFromError(error, "插件状态通知订阅失败。")
            .message,
        })
      }
    }
    if (isRemoteWeb()) {
      const stopReady = subscribeRemoteReady(invalidatePlugins)
      const stopState = subscribeRemotePluginState(invalidatePlugins)
      stopRemote = () => {
        stopState()
        stopReady()
      }
    } else if (typeof window !== "undefined") {
      window.addEventListener(
        "storage",
        (event) => {
          if (event.storageArea !== window.localStorage) return
          if (event.key !== DEVELOPER_MODE_KEY) return
          const developerMode = event.newValue === "true"
          if (snapshot.developerMode === developerMode) return
          update({
            developerMode,
            tab:
              !developerMode && snapshot.tab === "developer"
                ? "installed"
                : snapshot.tab,
          })
        },
        { signal: lifetime.signal }
      )
    }
    if (!lifetime.signal.aborted) await refreshPlugins().catch(() => {})
  })()
  return started
}

export async function readyPlugins(signal?: AbortSignal) {
  await startPluginStore()
  signal?.throwIfAborted()
  if (!snapshot.ready) await refreshPlugins()
  signal?.throwIfAborted()
  return snapshot.entries
}

export function getPluginDescriptor(id: string) {
  return Object.hasOwn(snapshot.pluginsById, id)
    ? snapshot.pluginsById[id]
    : undefined
}

export function findPluginByCapability(capability: string) {
  let fallback: PluginDescriptor | undefined
  for (const plugin of Object.values(snapshot.pluginsById)) {
    if (!plugin.capabilities?.backend?.includes(capability)) continue
    if (plugin.state === "active") return plugin
    fallback ??= plugin
  }
  return fallback
}

export function getPluginModule(plugin: PluginDescriptor) {
  const entry = snapshot.webModules[plugin.id]
  return entry && pluginWebKey(entry.descriptor) === pluginWebKey(plugin)
    ? entry.module
    : undefined
}

export function subscribePluginDescriptor(id: string, listener: () => void) {
  let previous = getPluginDescriptor(id)
  return subscribe(() => {
    const current = getPluginDescriptor(id)
    if (current === previous) return
    previous = current
    listener()
  })
}

export function subscribePluginByCapability(
  capability: string,
  listener: (plugin: PluginDescriptor | undefined) => void
) {
  let previous = findPluginByCapability(capability)
  return subscribe(() => {
    const current = findPluginByCapability(capability)
    if (current === previous) return
    previous = current
    listener(current)
  })
}

export function reportPluginLifecycleFailure(
  id: string,
  phase: "连接" | "释放"
) {
  update({ lifecycleError: `插件 ${id} 的会话${phase}失败，请重新加载插件。` })
}

export function reportPluginRenderFailure(
  plugin: PluginDescriptor,
  error: Error
) {
  const entry = snapshot.webModules[plugin.id]
  if (
    !plugin.development ||
    !entry ||
    pluginWebKey(entry.descriptor) !== pluginWebKey(plugin)
  )
    return
  const original = error.stack || error.message
  const stack = entry.mapStack?.(original) ?? original
  if (entry.runtimeError === stack) return
  const next = { ...entry, runtimeError: stack }
  update({
    entries: snapshot.entries.map((item) => (item === entry ? next : item)),
    webModules: byId({ ...snapshot.webModules, [plugin.id]: next }),
  })
}

export function applyPlugin(
  plugin: PluginDescriptor,
  task?: PluginPackageTask
) {
  return enqueue(async () => {
    const current = getPluginDescriptor(plugin.id)
    if (
      current &&
      (current.generation > plugin.generation ||
        current.revision > plugin.revision)
    )
      return
    const patch = task
      ? { tasks: byId({ ...snapshot.tasks, [plugin.id]: task }) }
      : {}
    const plugins = snapshot.entries.map((entry) =>
      entry.descriptor.id === plugin.id ? plugin : entry.descriptor
    )
    if (!current) plugins.push(plugin)
    await reconcile(plugins, patch, plugin.id)
  })
}

export function removePlugin(id: string) {
  return enqueue(async () => {
    const tasks = byId(snapshot.tasks)
    delete tasks[id]
    await reconcile(
      snapshot.entries.flatMap(({ descriptor }) =>
        descriptor.id === id ? [] : [descriptor]
      ),
      { tasks },
      id
    )
  })
}

export function runPluginAction<T>(
  id: string,
  action: ActionKind,
  run: () => Promise<T>
) {
  return runPluginActions([{ id, action }], run)
}

export async function runPluginActions<T>(
  actions: { id: string; action: ActionKind }[],
  run: () => Promise<T>
) {
  for (const { id, action } of actions) {
    if (Object.hasOwn(snapshot.pendingByPluginId, id))
      throw new Error("此插件已有操作正在进行。")
    if (action !== "cancel" && taskLabel(snapshot.tasks[id]))
      throw new Error("此插件已有任务正在进行。")
  }
  update({
    pendingByPluginId: byId({
      ...snapshot.pendingByPluginId,
      ...Object.fromEntries(actions.map(({ id, action }) => [id, action])),
    }),
  })
  try {
    return await run()
  } catch (error) {
    if (error instanceof RpcTransportError) invalidatePlugins()
    throw error
  } finally {
    const pendingByPluginId = byId(snapshot.pendingByPluginId)
    for (const { id } of actions) delete pendingByPluginId[id]
    update({ pendingByPluginId })
    if (actions.some(({ id }) => getPluginDescriptor(id)?.repositoryMode))
      refreshBrowserPlugins()
  }
}

// Follow a market installation across settings tabs. Refreshing the window
// reconnects to the host-owned task using the same status endpoint.
const marketPending = new Set<string>()
let installWatch = 0
let watchingInstall = false
let dismissedInstallTaskId = ""

function notifyInstallResult(task: RpcResults["pluginPublishedInstall"]) {
  const labels = new Map(
    snapshot.marketCatalog?.items.map((item) => [item.id, item.name] as const)
  )
  const label = (id: string) =>
    labels.get(id) ?? snapshot.pluginsById[id]?.name ?? id
  if (task.phase === "done") {
    notifyToast(`已完成：${task.ids.map(label).join("、")}`, {
      tone: "success",
    })
    return
  }
  if (task.phase === "cancelled") {
    notifyToast(task.error || "安装已取消。")
    return
  }
  const failed = task.results.filter((item) => !item.ok)
  const reasons = [
    ...new Set(failed.map((item) => item.message).filter(Boolean)),
  ]
  notifyToast(
    failed.length === 1
      ? `${label(failed[0].id)} 安装失败`
      : failed.length > 1
        ? `${failed.length} 个插件未完成安装`
        : "插件安装失败",
    { tone: "error", actions: task.error || reasons.join(" ") }
  )
}

export function dismissPublishedInstall() {
  dismissedInstallTaskId = snapshot.marketInstall?.taskId ?? ""
  update({ marketInstall: null, marketInstallError: "" })
}

export async function followPublishedInstall(
  initial?: RpcResults["pluginPublishedInstall"]
) {
  if (!initial && watchingInstall) return
  watchingInstall = true
  const watch = ++installWatch
  let next = initial
  let retryDelay = 1000
  try {
    while (!lifetime.signal.aborted && watch === installWatch) {
      try {
        const task =
          next ??
          (await rpcCall("pluginPublishedInstallStatus", {}, lifetime.signal))
        if (watch !== installWatch || lifetime.signal.aborted) return
        const pending = byId(snapshot.pendingByPluginId)
        for (const id of marketPending) delete pending[id]
        marketPending.clear()
        if (task?.phase === "running") {
          dismissedInstallTaskId = ""
          for (const id of task.ids) {
            if (pending[id]) continue
            marketPending.add(id)
            pending[id] = snapshot.pluginsById[id] ? "update" : "install"
          }
        }
        const dismissed =
          Boolean(task) &&
          task?.phase !== "running" &&
          task?.taskId === dismissedInstallTaskId
        const previous = snapshot.marketInstall
        update({
          marketInstall: dismissed ? null : task,
          marketInstallError: "",
          pendingByPluginId: pending,
        })
        if (dismissed) return
        if (task?.phase !== "running") {
          if (task) {
            if (
              initial?.taskId === task.taskId ||
              (previous?.taskId === task.taskId && previous.phase === "running")
            )
              notifyInstallResult(task)
            refreshBrowserPlugins()
            void refreshPluginMarket()
          }
          return
        }
        next = undefined
        retryDelay = 1000
      } catch (error) {
        if (watch !== installWatch || lifetime.signal.aborted) return
        update({ marketInstallError: feedbackFromError(error).message })
        if (!snapshot.marketInstall) return
        retryDelay = Math.min(8000, retryDelay * 2)
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelay))
    }
  } finally {
    if (watch === installWatch) watchingInstall = false
  }
}

const buildWatches = new Set<string>()

export async function resolveBuild(
  id: string,
  result: PluginDescriptor | PluginPackageTask
): Promise<PluginDescriptor> {
  if ("id" in result) return result
  const taskId = result.taskId
  if (!taskId) throw new Error("缺少构建任务编号，请刷新插件列表。")
  buildWatches.add(id)
  try {
    let task = result
    let retries = 0
    while (taskLabel(task)) {
      recordTask(id, task)
      await new Promise((resolve) => setTimeout(resolve, 750))
      lifetime.signal.throwIfAborted()
      try {
        task = await rpcCall("pluginPackageStatus", { id }, lifetime.signal)
        retries = 0
      } catch (error) {
        if (error instanceof RpcTransportError && ++retries <= 3) continue
        throw error
      }
      if (task.taskId !== taskId)
        throw new Error("构建任务已变化，请刷新插件列表。")
    }
    const { plugin, ...status } = task
    recordTask(id, status)
    if (task.phase === "done" && plugin) return plugin
    throw new Error(task.error || "未取得构建结果，请刷新插件列表。")
  } finally {
    buildWatches.delete(id)
    if (
      snapshot.tasks[id]?.taskId === taskId &&
      taskLabel(snapshot.tasks[id])
    ) {
      const tasks = byId(snapshot.tasks)
      delete tasks[id]
      update({ tasks })
    }
  }
}

export async function preparePluginPage(id: string) {
  const plugin = getPluginDescriptor(id)
  if (!plugin?.repositoryMode || isRemoteWeb()) return
  await runPluginAction(id, "openApplication", async () => {
    const result = await rpcCall("pluginChangeBuild", {
      action: "prepare",
      id,
      generation: plugin.generation,
      webGeneration: pluginWebGeneration(plugin),
    })
    await applyPlugin(await resolveBuild(id, result))
  })
}

export function configurePlugin(
  input: RpcRequests["pluginConfigure"],
  signal?: AbortSignal,
  waitForWeb = true
) {
  return runPluginAction(input.id, "configure", async () => {
    const plugin = await resolveBuild(
      input.id,
      await rpcCall("pluginConfigure", input, signal)
    )
    const applied = applyPlugin(plugin)
    // 基座启停还会更新依赖应用，浏览器收不到桌面端的目录变更事件。
    if (plugin.workbenchService) refreshBrowserPlugins()
    if (waitForWeb) await applied
    else void applied.catch(() => {})
    return plugin
  })
}

export function defaultPluginPage(plugin: PluginDescriptor, pageId?: string) {
  const remote = isRemoteWeb()
  const pages = plugin.contributions.filter(
    (page) =>
      page.kind === "page" &&
      !!page.host &&
      (!remote || (page.host === "app" && page.remote)) &&
      (pageId ? true : page.role !== "settings")
  )
  return pageId
    ? pages.find((page) => page.id === pageId)
    : (pages.find((page) => page.default) ?? pages[0])
}

export function settingsPluginPage(plugin: PluginDescriptor) {
  const remote = isRemoteWeb()
  return plugin.contributions.find(
    (page) =>
      page.kind === "page" &&
      page.host === "app" &&
      page.role === "settings" &&
      (!remote || page.remote)
  )
}

export async function resolvePluginAlias(
  alias: string,
  pluginId?: string,
  signal?: AbortSignal
) {
  const entries = await readyPlugins(signal)
  const matches = entries.flatMap(({ descriptor }) =>
    descriptor.state !== "active" || (pluginId && descriptor.id !== pluginId)
      ? []
      : descriptor.contributions.flatMap((page) =>
          page.kind === "page" &&
          page.host &&
          page.deepLinkAliases?.includes(alias)
            ? [{ pluginId: descriptor.id, pageId: page.id, host: page.host }]
            : []
        )
  )
  return matches.length === 1 ? matches[0] : undefined
}

export function pluginLaunchTarget(plugin: PluginDescriptor) {
  if (!plugin.enabled || plugin.state !== "active") return
  const page = defaultPluginPage(plugin)
  if (page) return page
  if (!isRemoteWeb() && plugin.cliCommands?.includes("open-application"))
    return { host: "native" as const, id: "open-application" }
}

export async function openPluginSettings(
  pluginOrId: PluginDescriptor | string,
  options?: { skipPrepare?: boolean; navigate?: (pluginId: string) => void }
) {
  const plugin =
    typeof pluginOrId === "string"
      ? getPluginDescriptor(pluginOrId)
      : pluginOrId
  const id = typeof pluginOrId === "string" ? pluginOrId : pluginOrId.id
  if (!options?.skipPrepare && plugin && settingsPluginPage(plugin)) {
    await preparePluginPage(id)
  }
  if (options?.navigate) options.navigate(id)
  else navigatePlugin({ kind: "config", pluginId: id })
}

async function openLocalPluginPage(
  plugin: PluginDescriptor,
  operation = "open"
): Promise<PluginOpenResult> {
  const result = await runPluginAction(plugin.id, "openLocal", async () => {
    if (plugin.repositoryMode && !isRemoteWeb()) {
      const prepared = await rpcCall("pluginChangeBuild", {
        action: "prepare",
        id: plugin.id,
        generation: plugin.generation,
        webGeneration: pluginWebGeneration(plugin),
      })
      await applyPlugin(await resolveBuild(plugin.id, prepared))
    }
    const current = getPluginDescriptor(plugin.id) ?? plugin
    const raw = await callPlugin<unknown>(
      current.id,
      operation,
      {},
      undefined,
      undefined,
      current.generation,
      pluginWebGeneration(current)
    )
    const parsed = parsePluginOpenResult(raw)
    if (parsed.kind === "url") await openPluginUrl(parsed.url)
    return parsed
  })
  return result
}

export async function openPluginEntry(
  pluginOrId: PluginDescriptor | string,
  options?: {
    pageId?: string
    context?: NavigationTarget["context"]
    expected?: { generation: number; webGeneration: number }
    onWorkspace?: (
      pluginId: string,
      pageId: string,
      context?: NavigationTarget["context"]
    ) => void
    onSettings?: (pluginId: string) => void
  }
) {
  const plugin =
    typeof pluginOrId === "string"
      ? getPluginDescriptor(pluginOrId)
      : pluginOrId
  if (!plugin || !plugin.enabled || plugin.state !== "active")
    throw new Error("对应插件当前不可用，请检查启用状态。")
  const target = options?.pageId
    ? defaultPluginPage(plugin, options.pageId)
    : pluginLaunchTarget(plugin)
  if (!target) {
    if (!options?.pageId && settingsPluginPage(plugin)) {
      await openPluginSettings(plugin, { navigate: options?.onSettings })
      return
    }
    throw new Error("对应插件没有可打开的页面。")
  }
  if (target.host === "native") {
    await openNativeApplication(plugin)
    return
  }
  if (target.host === "workbench") {
    await openWorkbenchPage(
      { pluginId: plugin.id, pageId: target.id, context: options?.context },
      options?.expected
    )
    return
  }
  if (target.host === "local") {
    const result = await openLocalPluginPage(plugin, target.operation)
    if (result.kind === "settings") {
      if (result.message) notifyToast(result.message)
      await openPluginSettings(plugin, {
        skipPrepare: true,
        navigate: options?.onSettings,
      })
    }
    return
  }
  await preparePluginPage(plugin.id)
  if (options?.onWorkspace) {
    options.onWorkspace(plugin.id, target.id, options.context)
  } else {
    navigatePlugin(
      { kind: "workspace", pluginId: plugin.id, pageId: target.id },
      options?.context
        ? { pluginId: plugin.id, pageId: target.id, context: options.context }
        : undefined
    )
  }
}

function openNativeApplication(plugin: PluginDescriptor) {
  return runPluginAction(plugin.id, "openApplication", async () => {
    const receipt = await rpcCall("pluginRunCli", {
      id: plugin.id,
      generation: plugin.generation,
      webGeneration: pluginWebGeneration(plugin),
      command: "open-application",
      args: [],
      callId: crypto.randomUUID(),
    })
    if (receipt.outcome !== "completed")
      throw new Error(
        receipt.message || receipt.stderr || "无法打开应用，请检查插件安装。"
      )
  })
}

export function openNavigationTarget(
  target: NavigationTarget,
  expected?: { generation: number; webGeneration: number },
  showPlugins?: (enter: () => void) => void
) {
  if (target.pluginId === "moon-workbench" && target.pageId === "home")
    return openWorkbenchPage(target, expected)
  return openPluginEntry(target.pluginId, {
    pageId: target.pageId,
    context: target.context,
    expected,
    ...(showPlugins && {
      onWorkspace: (pluginId: string, pageId: string) =>
        showPlugins(() =>
          navigatePlugin({ kind: "workspace", pluginId, pageId }, target)
        ),
      onSettings: (pluginId: string) =>
        showPlugins(() => navigatePlugin({ kind: "config", pluginId })),
    }),
  })
}

function openWorkbenchPage(
  { pluginId, pageId, context }: NavigationTarget,
  expected?: { generation: number; webGeneration: number }
) {
  return runPluginAction(pluginId, "openWorkbench", async () => {
    const check = () => {
      if (!expected) return
      const current = getPluginDescriptor(pluginId)
      if (
        !current?.enabled ||
        current.state !== "active" ||
        current.generation !== expected.generation ||
        pluginWebGeneration(current) !== expected.webGeneration
      )
        throw new Error("提醒所属插件或页面已变化，请从工作台查看。")
    }
    check()
    const { url } = await rpcCall("pluginOpenWorkbenchPage", {
      pluginId,
      pageId,
      context,
      ...(expected && {
        generation: expected.generation,
        webGeneration: expected.webGeneration,
      }),
    })
    check()
    await openLocalPluginUrl(url)
  })
}

function recordTask(id: string, task: PluginPackageTask) {
  update({ tasks: byId({ ...snapshot.tasks, [id]: task }) })
}

// Only the development browser uses HTTP without a notification channel.
async function followBrowserTask(id: string) {
  for (
    let delay = 750;
    taskLabel(snapshot.tasks[id]);
    delay = Math.min(delay * 2, 8000)
  ) {
    await new Promise((resolve) => setTimeout(resolve, delay))
    if (lifetime.signal.aborted || !taskLabel(snapshot.tasks[id])) return
    try {
      const task = await rpcCall("pluginPackageStatus", { id }, lifetime.signal)
      // A cancellation reply may have arrived while the status read was in flight.
      if (
        snapshot.tasks[id]?.phase !== "cancelling" ||
        task.phase !== "running"
      )
        recordTask(id, task)
      if (!taskLabel(task)) invalidatePlugins()
    } catch {
      // Retry only this active task; retain its last known phase.
    }
  }
}

export function packagePlugin(
  id: string,
  action: "install" | "update" | "remove" | "cancel"
) {
  return runPluginAction(id, action, async () => {
    const task =
      action === "cancel"
        ? await rpcCall("pluginPackageCancel", { id })
        : await rpcCall("pluginPackage", { id, action })
    if (action === "remove") await removePlugin(id)
    else if (!isTauri()) {
      recordTask(id, task)
      if (action !== "cancel" && taskLabel(task)) void followBrowserTask(id)
      else if (!taskLabel(task)) invalidatePlugins()
    }
    return task
  })
}

export function waitForPluginTask(id: string, initial: PluginPackageTask) {
  if (!taskLabel(initial)) return Promise.resolve(initial)
  return new Promise<PluginPackageTask>((resolve) => {
    const check = () => {
      const task = snapshot.tasks[id]
      if (task && !taskLabel(task)) {
        stop()
        clearTimeout(timeout)
        resolve(task)
      }
    }
    const stop = subscribe(check)
    const timeout = setTimeout(() => {
      stop()
      resolve({ ...initial, phase: "failed", error: "任务等待超时。" })
    }, 15 * 60_000)
    check()
  })
}

export function changePluginView(
  patch: Partial<
    Pick<
      State,
      "query" | "statusFilter" | "tab" | "developerMode" | "marketQuery"
    >
  >
) {
  if (patch.developerMode !== undefined) {
    writeDeveloperMode(patch.developerMode)
  }
  update(patch)
}

export function setPluginDraft(id: string, draft: ConfigurationDraft) {
  update({ draftsByPluginId: { ...snapshot.draftsByPluginId, [id]: draft } })
}

export function navigatePlugin(route: PluginRoute, target?: NavigationTarget) {
  update({ route, navigationTarget: target, tab: "installed" })
}

export function consumePluginTarget(target: NavigationTarget) {
  if (snapshot.navigationTarget === target)
    update({ navigationTarget: undefined })
}

export function guardPluginDraft(
  proceed: DraftGuard["proceed"],
  pluginId = snapshot.route !== "overview" && snapshot.route.kind === "config"
    ? snapshot.route.pluginId
    : "",
  toggling = false
) {
  if (!draftChanged(snapshot.draftsByPluginId[pluginId])) {
    void proceed()
    return
  }
  update({ draftGuard: { pluginId, proceed, toggling } })
}

export function closePluginDraftGuard() {
  update({ draftGuard: undefined })
}

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    lifetime.abort()
    unlisten?.()
    stopRemote?.()
    for (const entry of snapshot.entries) {
      try {
        entry.dispose?.()
      } catch {
        console.error("插件资源释放失败，请刷新页面。")
      }
    }
    listeners.clear()
  })

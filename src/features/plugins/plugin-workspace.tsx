import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import type {
  ConversationSnapshot,
  PluginDelivery,
  PluginDescriptor,
  RpcRequests,
} from "@/contracts/rpc.generated"
import type { PluginContext, PluginWebModule } from "./plugin-api"
import { pluginWebGeneration, type PluginWebEntry } from "./plugin-web"
import {
  refreshPlugins,
  reportPluginLifecycleFailure,
  reportPluginRenderFailure,
  usePluginStore,
} from "./plugin-store"
import { callPlugin, subscribePluginEvent } from "./plugin-service"
import { isRemoteWeb } from "@/lib/rpc/remote-transport"
import { rpcCall } from "@/lib/rpc/client"
import { PageErrorBoundary } from "@/components/feedback/page-error-boundary"
import { PluginSidebar, type PluginSidebarEntry } from "./plugin-sidebar"
import { PluginInteractionRequest } from "./plugin-interaction"
import { MessageSquare } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  GUIDE,
  tabKey,
  openSidebarTab,
  closeSidebarTab,
  readSidebarLayout,
  emptySidebarLayout,
  saveSidebarLayout,
  type PluginSidebarLayout,
} from "./plugin-sidebar-state"
import "./plugins.css"

export type PluginSessionRegistry = {
  entries: PluginWebEntry[]
  error: string
  ready?: boolean
}
type SessionContextFactory = (
  id: string,
  signal: AbortSignal,
  tabId?: string,
  resource?: string
) => PluginContext
type SessionProps = {
  sessionId: string
  cwd: string
  active: boolean
  onMaterial: PluginContext["reference"]
  snapshot?: ConversationSnapshot
  onReload?: () => void
  children: ReactNode
}
const SessionContext = createContext<null | {
  context: SessionContextFactory
  signals: ReadonlyMap<string, AbortSignal>
  modules: PluginSessionRegistry["entries"]
}>(null)
export function usePluginSession() {
  return useContext(SessionContext)
}

// Subscription owns the controller, including StrictMode's release/reconnect.
// Rendering only reads its snapshot and never revives an already aborted signal.
function createPluginLifetime() {
  let controller: AbortController | undefined
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => controller?.signal ?? null,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      if (!controller) {
        controller = new AbortController()
        for (const changed of listeners) changed()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          controller?.abort()
          controller = undefined
        }
      }
    },
  }
}
function usePluginLifetime() {
  const [owner] = useState(createPluginLifetime)
  return useSyncExternalStore(owner.subscribe, owner.getSnapshot, () => null)
}
const inactiveSignal = AbortSignal.abort()

function PluginTabUnavailable({
  title = "插件内容暂时无法显示",
  message,
  reload,
}: {
  title?: string
  message: string
  reload: () => Promise<void>
}) {
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState("")
  return (
    <Alert className="m-4 w-auto">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{issue || message}</p>
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => {
            setPending(true)
            setIssue("")
            void reload()
              .catch((error) =>
                setIssue(
                  error instanceof Error
                    ? error.message
                    : "重新加载失败，请重试。"
                )
              )
              .finally(() => setPending(false))
          }}
        >
          {pending ? "正在重新加载…" : "重新加载插件"}
        </Button>
      </AlertDescription>
    </Alert>
  )
}

function PluginSessionTab({
  getContext,
  pluginSignal,
  pluginId,
  tabId,
  resource,
  Content,
  payload,
  visible,
}: {
  getContext: SessionContextFactory
  pluginSignal: AbortSignal
  pluginId: string
  tabId: string
  resource?: string
  Content: NonNullable<PluginWebModule["tabs"]>[number]["component"]
  payload: unknown
  visible: boolean
}) {
  const lifetime = usePluginLifetime()
  const signal = useMemo(
    () => AbortSignal.any([pluginSignal, lifetime ?? inactiveSignal]),
    [pluginSignal, lifetime]
  )
  const context = useMemo(
    () => getContext(pluginId, signal, tabId, resource),
    [getContext, pluginId, signal, tabId, resource]
  )
  if (!lifetime || signal.aborted) return null
  return (
    <Content
      {...context}
      active={context.active && visible}
      payload={payload}
    />
  )
}

type SessionConnection = {
  generation: number
  webGeneration: number
  module?: PluginWebModule
  controller: AbortController
  dispose?: () => void
}

function createSessionConnections() {
  const connections = new Map<string, SessionConnection>()
  const listeners = new Set<() => void>()
  let signals: ReadonlyMap<string, AbortSignal> = new Map()
  const release = (id: string, connection: SessionConnection) => {
    connections.delete(id)
    connection.controller.abort()
    try {
      connection.dispose?.()
    } catch {
      reportPluginLifecycleFailure(id, "释放")
    }
  }
  const publish = () => {
    signals = new Map(
      Array.from(connections, ([id, connection]) => [
        id,
        connection.controller.signal,
      ])
    )
    listeners.forEach((listener) => listener())
  }
  return {
    getSnapshot: () => signals,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reconcile(entries: PluginWebEntry[], context: SessionContextFactory) {
      const wanted = new Map(
        entries
          .filter(({ descriptor }) => descriptor.state === "active")
          .map((entry) => [entry.descriptor.id, entry])
      )
      let changed = false
      for (const [id, connection] of connections) {
        const entry = wanted.get(id)
        if (
          entry &&
          entry.descriptor.generation === connection.generation &&
          pluginWebGeneration(entry.descriptor) === connection.webGeneration &&
          entry.module === connection.module
        )
          continue
        release(id, connection)
        changed = true
      }
      for (const [id, { descriptor, module }] of wanted) {
        if (connections.has(id)) continue
        const controller = new AbortController()
        const connection: SessionConnection = {
          controller,
          generation: descriptor.generation,
          webGeneration: pluginWebGeneration(descriptor),
          module,
        }
        connections.set(id, connection)
        changed = true
        try {
          connection.dispose =
            module?.connectSession?.(context(id, controller.signal)) ||
            undefined
        } catch {
          reportPluginLifecycleFailure(id, "连接")
        }
      }
      if (changed) publish()
    },
    dispose() {
      if (!connections.size) return
      for (const [id, connection] of [...connections].reverse())
        release(id, connection)
      publish()
    },
  }
}

/** Only the host owns the conversation container; plugins provide tab bodies. */
export function PluginSessionHost(props: SessionProps) {
  const entries = usePluginStore((state) => state.entries)
  const ready = usePluginStore((state) => state.ready)
  const error = usePluginStore(
    (state) => state.lifecycleError || state.readError
  )
  const registry = { entries, ready, error }
  return (
    <PluginSessionWorkspace
      key={props.sessionId}
      {...props}
      registry={registry}
    />
  )
}

/** The formal assembly also accepts isolated registry/services for the catalog. */
export function PluginSessionWorkspace({
  sessionId,
  cwd,
  active,
  onMaterial,
  snapshot,
  onReload,
  children,
  registry,
  call = callPlugin,
  reload = refreshPlugins,
  reply = (request) => rpcCall("conversationApprovalReply", request),
}: SessionProps & {
  registry: PluginSessionRegistry
  call?: typeof callPlugin
  reload?: () => Promise<void>
  reply?: (
    request: RpcRequests["conversationApprovalReply"]
  ) => Promise<unknown>
}) {
  const [initialLayout] = useState(() => {
    try {
      return { layout: readSidebarLayout(sessionId), error: "" }
    } catch {
      return {
        layout: emptySidebarLayout(),
        error: "插件面板布局无法读取，原记录保留。请检查本机存储后重新读取。",
      }
    }
  })
  const [layout, setLayout] = useState(initialLayout.layout)
  const [layoutReadError, setLayoutReadError] = useState(initialLayout.error)
  const [layoutWriteError, setLayoutWriteError] = useState("")
  const current = useRef(layout)
  const owner = useRef(active ? sessionId : undefined)
  const material = useRef(onMaterial)
  const snapshotRef = useRef(snapshot)
  const registryRef = useRef(registry.entries)
  useLayoutEffect(() => {
    current.current = layout
    owner.current = active ? sessionId : undefined
    material.current = onMaterial
    snapshotRef.current = snapshot
    registryRef.current = registry.entries
  }, [layout, onMaterial, snapshot, registry.entries, sessionId, active])
  const [connections] = useState(createSessionConnections)
  const signals = useSyncExternalStore(
    connections.subscribe,
    connections.getSnapshot
  )
  const update = useCallback(
    (fn: (previous: PluginSidebarLayout) => PluginSidebarLayout) =>
      setLayout(fn),
    []
  )
  useEffect(() => {
    if (layoutReadError) return
    let cancelled = false
    void Promise.resolve()
      .then(() => {
        if (cancelled) return
        saveSidebarLayout(sessionId, layout)
        setLayoutWriteError("")
      })
      .catch(() => {
        if (!cancelled)
          setLayoutWriteError(
            "插件面板布局尚未保存。当前调整仍待保存，请检查本机存储后重试。"
          )
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, layout, layoutReadError])
  const context = useCallback<SessionContextFactory>(
    (pluginId, lifetimeSignal, tabId, resource) => {
      const currentEntry = () =>
        registryRef.current.find((entry) => entry.descriptor.id === pluginId)
      const enabled = () =>
        !lifetimeSignal.aborted && currentEntry()?.descriptor.state === "active"
      return {
        pluginId,
        sessionId,
        cwd,
        resource,
        active,
        signal: lifetimeSignal,
        openTab: (id, payload) => {
          const entry = currentEntry()
          const hasInteraction =
            snapshotRef.current?.approvals?.some(
              (request) =>
                request.kind !== "tool" &&
                (request.pluginId || "pi") === pluginId
            ) ||
            snapshotRef.current?.pluginUi?.some(
              (ui) => ui.pluginId === pluginId && ui.lines.length
            )
          const registered =
            id === "pi-interaction"
              ? hasInteraction
              : entry?.module?.tabs?.some((tab) => tab.id === id) &&
                entry.descriptor.contributions.some(
                  (item) =>
                    item.kind === "session-tab" &&
                    item.id === id &&
                    (!isRemoteWeb() || item.remote)
                )
          if (!enabled() || !registered) return
          const definition = entry?.module?.tabs?.find((tab) => tab.id === id)
          const resource = definition?.resourceKey?.(payload)
          if (
            definition?.resourceKey &&
            (typeof resource !== "string" || !resource)
          )
            return
          const title =
            resource && definition?.title
              ? definition.title(resource)
              : entry?.descriptor.contributions.find(
                  (item) => item.kind === "session-tab" && item.id === id
                )?.title
          update((previous) =>
            openSidebarTab(previous, {
              pluginId,
              id,
              resource,
              title: typeof title === "string" ? title : id,
              payload,
            })
          )
        },
        closeTab: (id, requestedResource) => {
          if (!enabled()) return
          const selected = current.current.tabs.find(
            (tab) =>
              tab.pluginId === pluginId &&
              tabKey(tab) === current.current.selected
          )
          const targetId = id || tabId || selected?.id
          if (!targetId) return
          const targetResource =
            requestedResource ??
            (targetId === tabId
              ? resource
              : targetId === selected?.id
                ? selected.resource
                : undefined)
          const candidates = current.current.tabs.filter(
            (tab) =>
              tab.pluginId === pluginId &&
              tab.id === targetId &&
              (targetResource === undefined || tab.resource === targetResource)
          )
          if (candidates.length === 1)
            update((previous) =>
              closeSidebarTab(previous, tabKey(candidates[0]))
            )
        },
        reference: (value) => {
          return active && enabled() && owner.current === sessionId
            ? material.current(value)
            : "rejected"
        },
        call: <T,>(operation: string, input: object, signal?: AbortSignal) => {
          const descriptor: PluginDescriptor | undefined =
            currentEntry()?.descriptor
          return descriptor && !lifetimeSignal.aborted
            ? call<T>(
                pluginId,
                operation,
                input,
                sessionId,
                signal
                  ? AbortSignal.any([signal, lifetimeSignal])
                  : lifetimeSignal,
                descriptor.generation,
                descriptor.webGeneration
              )
            : Promise.reject(new Error("插件会话已结束，请重新打开。"))
        },
        onEvent: (event, listener) => {
          if (!enabled()) return () => {}
          const off = subscribePluginEvent(pluginId, event, listener)
          lifetimeSignal.addEventListener("abort", off, { once: true })
          return () => {
            lifetimeSignal.removeEventListener("abort", off)
            off()
          }
        },
      }
    },
    [sessionId, cwd, active, update, call]
  )
  useLayoutEffect(() => () => connections.dispose(), [connections, context])
  useLayoutEffect(() => {
    connections.reconcile(active ? registry.entries : [], context)
  }, [active, connections, context, registry.entries])
  const requests =
    snapshot?.approvals?.filter((request) => request.kind !== "tool") || []
  const entries: PluginSidebarEntry[] = registry.entries
    .filter((entry) => entry.descriptor.enabled)
    .flatMap((entry) =>
      entry.descriptor.contributions
        .filter(
          (item) =>
            item.kind === "session-tab" && (!isRemoteWeb() || item.remote)
        )
        .map((contribution) => {
          const tab =
            entry.descriptor.state === "active"
              ? entry.module?.tabs?.find((tab) => tab.id === contribution.id)
              : undefined
          const Content = tab?.component
          return {
            pluginId: entry.descriptor.id,
            id: contribution.id,
            title: contribution.title,
            owner: entry.descriptor.name,
            pending: 0,
            resource: !!tab?.resourceKey,
            unavailable: !tab,
            icon: tab?.icon,
            description: tab?.description,
            render: (
              openedTab: import("./plugin-sidebar-state").PluginTab,
              visible: boolean
            ) => (
              <PageErrorBoundary
                key={`${entry.descriptor.id}:${pluginWebGeneration(entry.descriptor)}`}
                title={`${entry.descriptor.name} 页面渲染异常`}
                description="插件界面遇到未捕获错误，已保存的数据不受影响。"
                onError={(error) =>
                  reportPluginRenderFailure(entry.descriptor, error)
                }
              >
                {Content ? (
                  <div
                    className="contents"
                    data-moon-plugin-root={
                      entry.descriptor.webPluginId || entry.descriptor.id
                    }
                  >
                    <PluginSessionTab
                      getContext={context}
                      pluginSignal={
                        signals.get(entry.descriptor.id) ?? inactiveSignal
                      }
                      pluginId={entry.descriptor.id}
                      tabId={contribution.id}
                      resource={openedTab.resource}
                      Content={Content}
                      visible={visible}
                      payload={openedTab.payload}
                    />
                  </div>
                ) : (
                  <PluginTabUnavailable
                    message={
                      entry.error ||
                      entry.descriptor.error ||
                      "插件尚未完成加载或未注册此内容。"
                    }
                    reload={reload}
                  />
                )}
              </PageErrorBoundary>
            ),
          }
        })
    )
  const unavailablePlugins = registry.entries.filter((entry) =>
    entries.some(
      (item) => item.pluginId === entry.descriptor.id && item.unavailable
    )
  )
  const uiIds = new Set([
    ...(snapshot?.pluginUi || [])
      .filter((ui) => ui.lines.length)
      .map((ui) => ui.pluginId),
    ...requests.map((request) => request.pluginId || "pi"),
  ])
  for (const pluginId of uiIds) {
    const entry = registry.entries.find(
      (item) =>
        item.descriptor.id === pluginId && item.descriptor.state === "active"
    )
    if (!entry && pluginId !== "pi") continue
    const pending = requests.filter(
      (request) => (request.pluginId || "pi") === pluginId
    )
    entries.push({
      pluginId,
      id: "pi-interaction",
      title: entry ? `${entry.descriptor.name} · 交互` : "插件交互",
      icon: MessageSquare,
      owner: entry?.descriptor.name || "插件",
      pending: pending.length,
      render: () => (
        <div className="plugin-interaction">
          {pending.map((request) => (
            <PluginInteractionRequest
              key={request.id}
              request={request}
              sessionId={sessionId}
              epoch={snapshot?.epoch || ""}
              onReload={onReload}
              onReply={(value) =>
                reply({
                  sessionId,
                  approvalId: request.id,
                  runId: request.runId,
                  value,
                })
              }
            />
          ))}
          {(snapshot?.pluginUi || [])
            .find((ui) => ui.pluginId === pluginId)
            ?.lines.map((line, index) => (
              <p className="plugin-interaction-copy" key={index}>
                {line}
              </p>
            ))}
        </div>
      ),
    })
  }
  const membership = JSON.stringify(
    entries.map(({ pluginId, id }) => tabKey({ pluginId, id })).sort()
  )
  const registryReady = registry.ready ?? registry.entries.length > 0
  const hasSnapshot = snapshot !== undefined
  useEffect(() => {
    if (!registryReady) return
    const keys = new Set<string>(JSON.parse(membership))
    // Session snapshots arrive after the initial registry; keep pending interaction tabs until then.
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      update((previous) => {
        const tabs = previous.tabs.filter(
          (tab) =>
            keys.has(tabKey({ pluginId: tab.pluginId, id: tab.id })) ||
            (!hasSnapshot && tab.id === "pi-interaction")
        )
        if (tabs.length === previous.tabs.length) return previous
        const selected =
          previous.selected === GUIDE ||
          tabs.some((tab) => tabKey(tab) === previous.selected)
            ? previous.selected
            : tabs.length
              ? tabKey(tabs.at(-1)!)
              : previous.guide
                ? GUIDE
                : ""
        return {
          ...previous,
          tabs,
          selected,
          expanded: previous.expanded && !!selected,
        }
      })
    })
    return () => {
      cancelled = true
    }
  }, [membership, registryReady, hasSnapshot, update])
  const value = useMemo(
    () => ({ context, signals, modules: registry.entries }),
    [context, signals, registry.entries]
  )
  if (layoutReadError)
    return (
      <SessionContext value={value}>
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="p-3 pb-0">
            <Alert variant="destructive">
              <AlertTitle>插件面板布局读取失败</AlertTitle>
              <AlertDescription className="flex flex-col gap-2">
                <span>{layoutReadError}</span>
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      try {
                        setLayout(readSidebarLayout(sessionId))
                        setLayoutReadError("")
                      } catch {
                        setLayoutReadError(
                          "插件面板布局仍无法读取，原记录保留。"
                        )
                      }
                    }}
                  >
                    重新读取面板布局
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          </div>
          {children}
        </div>
      </SessionContext>
    )
  return (
    <SessionContext value={value}>
      <PluginSidebar
        sessionId={sessionId}
        active={active}
        layout={layout}
        entries={entries}
        error={registry.error}
        recovery={
          unavailablePlugins.length
            ? unavailablePlugins.map((entry) => (
                <PluginTabUnavailable
                  key={entry.descriptor.id}
                  title={`${entry.descriptor.name}暂时无法显示`}
                  message={
                    entry.error ||
                    entry.descriptor.error ||
                    "插件尚未完成加载或未注册会话内容。"
                  }
                  reload={reload}
                />
              ))
            : undefined
        }
        onOpen={(tab) => {
          if (
            active &&
            entries.some(
              (entry) => entry.pluginId === tab.pluginId && entry.id === tab.id
            )
          )
            update((previous) =>
              openSidebarTab(previous, {
                pluginId: tab.pluginId,
                id: tab.id,
                title: tab.title,
                payload: tab.payload,
              })
            )
        }}
        onSelect={(key) =>
          update((previous) => ({
            ...previous,
            selected: key,
            guide: previous.guide || key === GUIDE,
            expanded: true,
          }))
        }
        onClose={(key) => update((previous) => closeSidebarTab(previous, key))}
        onCollapse={() =>
          update((previous) => ({ ...previous, expanded: false }))
        }
        onExpand={() =>
          update((previous) => {
            const retained = previous.tabs.some(
              (tab) =>
                tabKey(tab) === previous.selected &&
                entries.some(
                  (entry) =>
                    entry.pluginId === tab.pluginId && entry.id === tab.id
                )
            )
            if ((previous.selected === GUIDE && previous.guide) || retained)
              return { ...previous, expanded: true }
            const doors = entries.filter(
              (entry) => !entry.resource && !entry.unavailable
            )
            if (doors.length > 0)
              return openSidebarTab(previous, {
                pluginId: doors[0].pluginId,
                id: doors[0].id,
                title: doors[0].title,
              })
            return { ...previous, guide: true, selected: GUIDE, expanded: true }
          })
        }
        onWidthChange={(width) =>
          update((previous) => ({
            ...previous,
            width: Math.max(320, Math.min(720, width)),
          }))
        }
      >
        {layoutWriteError && (
          <Alert variant="destructive">
            <AlertTitle>插件面板布局未保存</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <span>{layoutWriteError}</span>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    try {
                      saveSidebarLayout(sessionId, layout)
                      setLayoutWriteError("")
                    } catch {
                      setLayoutWriteError(
                        "插件面板布局仍未保存，请检查本机存储后重试。"
                      )
                    }
                  }}
                >
                  重试保存布局
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}
        {children}
      </PluginSidebar>
    </SessionContext>
  )
}

export function PluginDelivery({
  delivery,
  records = [delivery],
}: {
  delivery: PluginDelivery
  records?: PluginDelivery[]
}) {
  const host = usePluginSession()
  const entry = host?.modules.find(
    (entry) =>
      entry.descriptor.id === delivery.pluginId &&
      entry.descriptor.state === "active"
  )
  const Component = entry?.descriptor.contributions.some(
    (c) =>
      c.kind === "delivery" &&
      c.id === delivery.kind &&
      c.version === delivery.version &&
      (!isRemoteWeb() || c.remote)
  )
    ? entry.module?.deliveries?.find(
        (item) => item.id === delivery.kind && item.version === delivery.version
      )?.component
    : undefined
  const summary = records
    .map((record) => record.summary || "已有交付记录，当前无法加载专用展示。")
    .join("\n")
  return (
    <div
      className="plugin-delivery"
      data-plugin={delivery.pluginId}
      data-moon-plugin-root={entry?.descriptor.webPluginId || delivery.pluginId}
    >
      {Component && host && delivery.pluginId && entry ? (
        <DeliveryBoundary
          key={`${delivery.pluginId}:${pluginWebGeneration(entry.descriptor)}:${delivery.kind}:${delivery.version}`}
          fallback={summary}
          onError={(error) =>
            reportPluginRenderFailure(entry.descriptor, error)
          }
        >
          <PluginDeliveryContent
            Content={Component}
            delivery={delivery}
            records={records}
            getContext={host.context}
            signal={host.signals.get(delivery.pluginId) ?? inactiveSignal}
          />
        </DeliveryBoundary>
      ) : (
        <p>{summary}</p>
      )}
    </div>
  )
}
function PluginDeliveryContent({
  Content,
  delivery,
  records,
  getContext,
  signal,
}: {
  Content: NonNullable<PluginWebModule["deliveries"]>[number]["component"]
  delivery: PluginDelivery
  records: PluginDelivery[]
  getContext: SessionContextFactory
  signal: AbortSignal
}) {
  const context = useMemo(
    () => getContext(delivery.pluginId!, signal),
    [getContext, delivery.pluginId, signal]
  )
  return <Content delivery={delivery} deliveries={records} context={context} />
}

import { Component as ReactComponent } from "react"
class DeliveryBoundary extends ReactComponent<
  { children: ReactNode; fallback: string; onError?: (error: Error) => void },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: Error) {
    this.props.onError?.(error)
  }
  render() {
    return this.state.failed ? (
      <Alert variant="destructive">
        <AlertTitle>交付视图加载失败</AlertTitle>
        <AlertDescription className="flex flex-col gap-1">
          <span>以下为已保存的交付摘要：</span>
          <span>{this.props.fallback}</span>
        </AlertDescription>
      </Alert>
    ) : (
      this.props.children
    )
  }
}

export function PluginDeliveryList({ records }: { records: PluginDelivery[] }) {
  const groups = new Map<string, PluginDelivery[]>()
  for (const record of records) {
    const key = `${record.pluginId || "legacy"}:${record.kind}:${record.version}`
    const group = groups.get(key) || []
    group.push(record)
    groups.set(key, group)
  }
  return (
    <div aria-label="本轮交付">
      {[...groups].map(([key, group]) => (
        <PluginDelivery key={key} delivery={group[0]} records={group} />
      ))}
    </div>
  )
}

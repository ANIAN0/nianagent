import * as React from "react"
import * as ReactDOM from "react-dom"
import * as JSXRuntime from "react/jsx-runtime"
import * as JSXDevRuntime from "react/jsx-dev-runtime"
import { useEffect, useSyncExternalStore } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { notifyToast } from "@/components/ui/notification-toast"
import { rpcCall } from "@/lib/rpc/client"
import { feedbackFromError } from "@/lib/operation-issue"
import { isRemoteWeb, subscribeRemoteReady } from "@/lib/rpc/remote-transport"
import type { PluginDescriptor } from "@/contracts/rpc.generated"
import {
  callPlugin,
  pluginsChanged,
  subscribePluginEvent,
} from "./plugin-service"
import type { PluginWebModule, PluginWebFactory } from "./plugin-api"
import { pluginWebUi } from "./plugin-web-ui"
import { pluginWebHostExtras } from "./plugin-web-host"
import { inlinePluginSourceMap } from "./plugin-source-map"
export type { PluginWebModule } from "./plugin-api"

const bundled = import.meta.glob<{ default: PluginWebModule }>(
  "../../../backend/plugins/*/web.tsx"
)
const listeners = new Set<() => void>()
type Entry = {
  descriptor: PluginDescriptor
  module?: PluginWebModule
  error?: string
  runtimeError?: string
  mapStack?: (stack: string) => string
  dispose?: () => void
  updateGeneration?: (generation: number) => void
}
let entries: Entry[] = []
let registryError = ""
let revision = 0
let refreshing: Promise<void> | undefined
let again = false
const notify = () => {
  revision++
  listeners.forEach((listener) => listener())
}
export function reportPluginLifecycleFailure(
  pluginId: string,
  phase: "连接" | "释放"
) {
  registryError = `插件 ${pluginId} 的会话${phase}失败，请重新加载插件；其他插件保持各自状态。`
  notify()
}
export const pluginWebGeneration = (p: PluginDescriptor) =>
  p.webGeneration ?? p.generation
const key = (p: PluginDescriptor) =>
  `${p.id}:${pluginWebGeneration(p)}:${p.state}`
export function reportPluginRenderFailure(
  descriptor: PluginDescriptor,
  error: Error
) {
  if (!descriptor.development) return
  const current = entries.find(
    (entry) => key(entry.descriptor) === key(descriptor)
  )
  if (!current) return
  const original = error.stack || error.message
  const stack = current.mapStack?.(original) ?? original
  if (current.runtimeError === stack) return
  current.runtimeError = stack
  notify()
}
export function bundledPluginLoader(id: string) {
  return bundled[`../../../backend/plugins/${id}/web.tsx`]
}

export function validateWebModule(
  descriptor: PluginDescriptor,
  module: PluginWebModule
) {
  if (
    module.apiVersion !== 1 ||
    (module.id !== descriptor.id && module.id !== descriptor.webPluginId)
  )
    throw new Error("插件前端身份或接口版本不匹配。")
  const registered = [
    ...(module.pages || []).map((p) => ({
      ...p,
      kind: "page",
      version: 1,
    })),
    ...(module.tabs || []).map((p) => ({
      ...p,
      kind: "session-tab",
      version: 1,
    })),
    ...(module.deliveries || []).map((p) => ({ ...p, kind: "delivery" })),
  ]
  const seen = new Set<string>()
  for (const item of registered) {
    const identity = `${item.kind}:${item.id}:${item.version}`
    if (
      seen.has(identity) ||
      (item.kind === "session-tab" && item.id === "pi-interaction") ||
      !descriptor.contributions.some(
        (c) =>
          c.id === item.id && c.kind === item.kind && c.version === item.version
      )
    )
      throw new Error("插件注册了重复或未声明的界面贡献。")
    seen.add(identity)
  }
}

function registerWebRuntime() {
  Object.defineProperty(globalThis, "__MOON_PLUGIN_RUNTIME__", {
    configurable: true,
    value: Object.freeze({
      react: React,
      "react-dom": ReactDOM,
      "react/jsx-runtime": JSXRuntime,
      "react/jsx-dev-runtime": JSXDevRuntime,
    }),
  })
}

async function installPluginStyle(
  url: string,
  descriptor: PluginDescriptor,
  signal: AbortSignal
) {
  const css = await (await fetch(url, { signal })).text()
  signal.throwIfAborted()
  if (
    typeof CSSStyleSheet !== "undefined" &&
    "replaceSync" in CSSStyleSheet.prototype &&
    "adoptedStyleSheets" in document
  ) {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (current) => current !== sheet
      )
    }
  }
  const style = document.createElement("style")
  style.dataset.moonPlugin = descriptor.id
  style.dataset.generation = String(pluginWebGeneration(descriptor))
  style.textContent = css
  document.head.append(style)
  return () => style.remove()
}

async function load(descriptor: PluginDescriptor): Promise<Entry> {
  const urls: string[] = []
  const lifetime = new AbortController()
  let module: PluginWebModule | undefined
  let portalContainer: HTMLElement | undefined
  let removeStyle: (() => void) | undefined
  let mapStack: Entry["mapStack"]
  let generation = descriptor.generation
  const updateGeneration = (next: number) => {
    generation = Math.max(generation, next)
  }
  const dispose = () => {
    lifetime.abort()
    try {
      module?.dispose?.()
    } finally {
      removeStyle?.()
      portalContainer?.remove()
      urls.forEach(URL.revokeObjectURL)
    }
  }
  try {
    if (descriptor.sourceKind === "bundled" && !descriptor.webEntry) {
      const loader = bundledPluginLoader(descriptor.id)
      if (loader) module = (await loader()).default
    } else if (descriptor.webEntry) {
      const resource = async (path: string, signal?: AbortSignal) => {
        const result = await rpcCall(
          "pluginResource",
          {
            id: descriptor.id,
            path,
            generation: descriptor.generation,
            webGeneration: descriptor.webGeneration,
          },
          AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])])
        )
        const bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))
        const url = URL.createObjectURL(
          new Blob([bytes], { type: result.mime })
        )
        urls.push(url)
        return url
      }
      registerWebRuntime()
      const url = await resource(descriptor.webEntry)
      if (descriptor.development) {
        const code = await (
          await fetch(url, { signal: lifetime.signal })
        ).text()
        mapStack = inlinePluginSourceMap(code, url)
      }
      const imported = (await import(/* @vite-ignore */ url)) as {
        default: PluginWebFactory
      }
      const portal = document.createElement("div")
      portal.dataset.moonPluginRoot = descriptor.webPluginId || descriptor.id
      portal.dataset.moonPluginPortal = ""
      document.body.append(portal)
      portalContainer = portal
      const combineSignal = (signal?: AbortSignal) =>
        signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal
      const scopedSubscription = (subscribe: () => () => void) => {
        if (lifetime.signal.aborted) return () => {}
        const off = subscribe()
        lifetime.signal.addEventListener("abort", off, { once: true })
        return () => {
          lifetime.signal.removeEventListener("abort", off)
          off()
        }
      }
      const configurationOf = ({
        enabled,
        revision,
        configuration,
      }: PluginDescriptor) => ({
        enabled,
        revision,
        configuration,
      })
      module = await imported.default({
        apiVersion: 1,
        pluginId: descriptor.id,
        React,
        portalContainer: portal,
        ui: pluginWebUi,
        host: {
          ...pluginWebHostExtras(descriptor.id, combineSignal),
          isRemote: isRemoteWeb(),
          isDesktop: isTauri(),
          async readConfiguration(signal) {
            const list = await rpcCall("pluginList", {}, combineSignal(signal))
            const plugin = list.find(({ id }) => id === descriptor.id)
            return plugin && configurationOf(plugin)
          },
          async configure(next, signal) {
            const result = await rpcCall(
              "pluginConfigure",
              {
                ...next,
                id: descriptor.id,
                generation,
                webGeneration: pluginWebGeneration(descriptor),
              },
              combineSignal(signal)
            )
            if (pluginWebGeneration(result) === pluginWebGeneration(descriptor))
              updateGeneration(result.generation)
            return configurationOf(result)
          },
          onConfigurationChange: (listener) =>
            scopedSubscription(() => {
              window.addEventListener("moon:plugins-changed", listener)
              return () =>
                window.removeEventListener("moon:plugins-changed", listener)
            }),
          async openLocalUrl(value) {
            const url = new URL(value)
            if (
              isRemoteWeb() ||
              url.protocol !== "http:" ||
              !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
              url.username ||
              url.password
            )
              throw new Error("当前客户端仅能打开本机回环工作台。")
            if (isTauri()) await invoke("open_local_url", { url: url.href })
            else window.open(url.href, "_blank", "noopener,noreferrer")
          },
          notify: notifyToast,
          refresh: pluginsChanged,
        },
        call: <T>(
          operation: string,
          input: object,
          sessionId?: string,
          signal?: AbortSignal
        ) =>
          callPlugin<T>(
            descriptor.id,
            operation,
            input,
            sessionId,
            combineSignal(signal),
            generation,
            pluginWebGeneration(descriptor)
          ),
        resource,
        onEvent: (event, listener) =>
          scopedSubscription(() =>
            subscribePluginEvent(descriptor.id, event, listener)
          ),
      })
      if (descriptor.webStyle)
        removeStyle = await installPluginStyle(
          await resource(descriptor.webStyle),
          descriptor,
          lifetime.signal
        )
    }
    if (module) {
      if (isRemoteWeb()) {
        const allows = (kind: string, id: string, version = 1) =>
          descriptor.contributions.some(
            (item) =>
              item.kind === kind &&
              item.id === id &&
              item.version === version &&
              item.remote
          )
        module = {
          ...module,
          pages: module.pages?.filter((item) => allows("page", item.id)),
          tabs: module.tabs?.filter((item) => allows("session-tab", item.id)),
          deliveries: module.deliveries?.filter((item) =>
            allows("delivery", item.id, item.version)
          ),
        }
      }
      validateWebModule(descriptor, module)
    }
    return {
      descriptor,
      module,
      mapStack,
      dispose,
      updateGeneration,
    }
  } catch (error) {
    let cleanupFailed = false
    try {
      dispose()
    } catch {
      cleanupFailed = true
    }
    return {
      descriptor,
      error:
        feedbackFromError(error, "插件前端未能加载。").message +
        (cleanupFailed ? " 插件资源释放也未完成，请重新启动 moon。" : "") +
        (descriptor.development && error instanceof Error && error.stack
          ? `\n${mapStack?.(error.stack) ?? error.stack}`
          : ""),
    }
  }
}
export function refreshPluginRegistry() {
  if (refreshing) {
    again = true
    return refreshing
  }
  refreshing = (async () => {
    try {
      const descriptors = await rpcCall("pluginList", {})
      const previous = new Map(entries.map((e) => [key(e.descriptor), e]))
      const next: Entry[] = []
      for (const descriptor of descriptors) {
        const old = previous.get(key(descriptor))
        if (old) {
          old.updateGeneration?.(descriptor.generation)
          next.push(
            old.descriptor === descriptor ||
              JSON.stringify(old.descriptor) === JSON.stringify(descriptor)
              ? old
              : { ...old, descriptor }
          )
          previous.delete(key(descriptor))
        } else
          next.push(
            descriptor.state === "active" &&
              (!isRemoteWeb() ||
                descriptor.contributions.some((item) => item.remote))
              ? await load(descriptor)
              : { descriptor }
          )
      }
      const cleanupFailures: string[] = []
      previous.forEach((e) => {
        try {
          e.dispose?.()
        } catch {
          cleanupFailures.push(e.descriptor.id)
        }
      })
      const updated =
        entries.length !== next.length ||
        next.some((entry, index) => entry !== entries[index])
      if (updated) entries = next
      const previousError = registryError
      registryError = cleanupFailures.length
        ? `插件卸载未完成：${cleanupFailures.join("、")}。请重新启动 moon。`
        : ""
      if (updated || previousError !== registryError) notify()
    } catch (error) {
      registryError = feedbackFromError(
        error,
        "插件目录未能更新，请重新读取。"
      ).message
      notify()
      throw error
    } finally {
      refreshing = undefined
      if (again) {
        again = false
        void refreshPluginRegistry().catch(() => {})
      }
    }
  })()
  return refreshing
}
const changed = () => {
  void refreshPluginRegistry().catch(() => {})
}
if (typeof window !== "undefined")
  window.addEventListener("moon:plugins-changed", changed)
const reconnect = isRemoteWeb() ? subscribeRemoteReady(changed) : undefined
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    window.removeEventListener("moon:plugins-changed", changed)
    reconnect?.()
    entries.forEach((entry) => {
      try {
        entry.dispose?.()
      } catch {
        console.error("moon 开发页面热重载：插件资源释放失败，请刷新页面。")
      }
    })
    listeners.clear()
  })
export function usePluginRegistry(enabled = true) {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => revision
  )
  useEffect(() => {
    // The registry records errors for every refresh owner, including background events.
    if (enabled) void refreshPluginRegistry().catch(() => {})
  }, [enabled])
  return {
    entries,
    error: registryError,
  }
}
export function getPluginModule(plugin: PluginDescriptor) {
  const identity = key(plugin)
  return entries.find((entry) => key(entry.descriptor) === identity)?.module
}

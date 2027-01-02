import * as React from "react"
import * as ReactDOM from "react-dom"
import * as JSXRuntime from "react/jsx-runtime"
import * as JSXDevRuntime from "react/jsx-dev-runtime"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { notifyToast } from "@/components/ui/notification-toast"
import { rpcCall } from "@/lib/rpc/client"
import { feedbackFromError } from "@/lib/operation-issue"
import { isRemoteWeb } from "@/lib/rpc/remote-transport"
import type { PluginDescriptor } from "@/contracts/rpc.generated"
import { callPlugin, subscribePluginEvent } from "./plugin-service"
import type { PluginWebModule, PluginWebFactory } from "./plugin-api"
import { pluginWebUi } from "./plugin-web-ui"
import { pluginWebHostExtras } from "./plugin-web-host"
import { inlinePluginSourceMap } from "./plugin-source-map"
export type { PluginWebModule } from "./plugin-api"

export type PluginWebEntry = {
  descriptor: PluginDescriptor
  module?: PluginWebModule
  error?: string
  runtimeError?: string
  mapStack?: (stack: string) => string
  dispose?: () => void
  updateGeneration?: (generation: number) => void
}
type PluginWebState = {
  read: (id: string) => PluginDescriptor | undefined
  configure: (
    input: Parameters<typeof rpcCall<"pluginConfigure">>[1],
    signal: AbortSignal
  ) => Promise<PluginDescriptor>
  subscribe: (id: string, listener: () => void) => () => void
  refresh: () => void
}
export const pluginWebGeneration = (plugin: PluginDescriptor) =>
  plugin.webGeneration ?? plugin.generation
export const pluginWebKey = (plugin: PluginDescriptor) =>
  JSON.stringify([plugin.id, pluginWebGeneration(plugin), plugin.state])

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
  styleBlob: Blob,
  descriptor: PluginDescriptor,
  signal: AbortSignal
) {
  const css = await styleBlob.text()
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

export async function loadPluginWeb(
  descriptor: PluginDescriptor,
  state: PluginWebState
): Promise<PluginWebEntry> {
  const urls: string[] = []
  const lifetime = new AbortController()
  let module: PluginWebModule | undefined
  let portalContainer: HTMLElement | undefined
  let removeStyle: (() => void) | undefined
  let mapStack: PluginWebEntry["mapStack"]
  let loadingRemoteScript = false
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
    if (descriptor.webEntry) {
      const remote = isRemoteWeb()
      if (remote && !descriptor.contributions.some((item) => item.remote))
        throw new Error("此插件未授权远程加载。")
      const readResource = async (path: string, signal?: AbortSignal) => {
        const result = await rpcCall(
          "pluginResource",
          {
            id: descriptor.id,
            path,
            generation,
            webGeneration: descriptor.webGeneration,
          },
          AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])])
        )
        if (
          remote &&
          path === descriptor.webEntry &&
          result.mime !== "text/javascript"
        )
          throw new Error("远程插件入口必须是 JavaScript 资源。")
        const bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))
        return new Blob([bytes], { type: result.mime })
      }
      const objectUrl = (blob: Blob) => {
        lifetime.signal.throwIfAborted()
        const url = URL.createObjectURL(blob)
        urls.push(url)
        return url
      }
      registerWebRuntime()
      const entry = await readResource(descriptor.webEntry)
      const url = objectUrl(entry)
      loadingRemoteScript = remote
      if (descriptor.development)
        mapStack = inlinePluginSourceMap(await entry.text(), url)
      lifetime.signal.throwIfAborted()
      const imported = (await import(/* @vite-ignore */ url)) as {
        default: PluginWebFactory
      }
      loadingRemoteScript = false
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
      let savedConfiguration: PluginDescriptor | undefined
      let refreshAfterConfigure = false
      module = await imported.default({
        apiVersion: 1,
        pluginId: descriptor.id,
        React,
        portalContainer: portal,
        ui: pluginWebUi,
        host: {
          ...pluginWebHostExtras(
            descriptor.stableId ?? descriptor.id,
            descriptor.capabilities?.web ?? [],
            combineSignal
          ),
          features: descriptor.hostFeatures,
          isRemote: isRemoteWeb(),
          isDesktop: isTauri(),
          async readConfiguration(signal) {
            combineSignal(signal).throwIfAborted()
            const current = state.read(descriptor.id) ?? descriptor
            return configurationOf(
              savedConfiguration &&
                savedConfiguration.revision > current.revision
                ? savedConfiguration
                : current
            )
          },
          async configure(next, signal) {
            const result = await state.configure(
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
            savedConfiguration = result
            refreshAfterConfigure = true
            return configurationOf(result)
          },
          onConfigurationChange: (listener) =>
            scopedSubscription(() => state.subscribe(descriptor.id, listener)),
          openLocalUrl: openLocalPluginUrl,
          notify: notifyToast,
          refresh() {
            if (!refreshAfterConfigure) state.refresh()
            refreshAfterConfigure = false
          },
        },
        call: <T>(
          operation: string,
          input: object,
          sessionId?: string,
          signal?: AbortSignal
        ) => {
          refreshAfterConfigure = false
          return callPlugin<T>(
            descriptor.id,
            operation,
            input,
            sessionId,
            combineSignal(signal),
            generation,
            pluginWebGeneration(descriptor)
          )
        },
        resource: async (path, signal) =>
          objectUrl(await readResource(path, signal)),
        onEvent: (event, listener) =>
          scopedSubscription(() =>
            subscribePluginEvent(descriptor.id, event, listener)
          ),
      })
      if (descriptor.webStyle)
        removeStyle = await installPluginStyle(
          await readResource(descriptor.webStyle),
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
        feedbackFromError(
          error,
          loadingRemoteScript
            ? "已收到插件资源，但远程页面无法加载脚本。请检查浏览器是否提示内容安全策略（CSP）拦截，或在桌面端打开。"
            : "插件前端未能加载。"
        ).message +
        (cleanupFailed ? " 插件资源释放也未完成，请重新启动 moon。" : "") +
        (descriptor.development && error instanceof Error && error.stack
          ? `\n${mapStack?.(error.stack) ?? error.stack}`
          : ""),
    }
  }
}
export async function openLocalPluginUrl(value: string) {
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
}

export async function openPluginUrl(value: string) {
  const url = new URL(value)
  if (
    url.href.length > 16000 ||
    Array.from(url.href).some((char) => {
      const code = char.charCodeAt(0)
      return code < 32 || code === 127
    }) ||
    url.username ||
    url.password
  )
    throw new Error("插件页面地址无效。")
  if (url.protocol === "https:") {
    if (isTauri()) await invoke("open_authorization_url", { url: url.href })
    else window.open(url.href, "_blank", "noopener,noreferrer")
    return
  }
  await openLocalPluginUrl(url.href)
}

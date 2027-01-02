import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { notifyToast, dismissToast } from "@/components/ui/notification-toast"
import { feedbackFromError } from "@/lib/operation-issue"
import {
  getPluginDescriptor,
  openNavigationTarget,
  readyPlugins,
  usePluginStore,
} from "./plugin-store"
import { pluginWebGeneration } from "./plugin-web"

type Alias = { alias: string; pluginId?: string; projectId?: string }
type Notice = {
  id: string
  kind: "notice"
  notified: boolean
  data: {
    pluginId: string
    generation: number
    webGeneration: number
    payload: {
      pageId: string
      context?: Record<string, unknown>
      message: string
      restored?: boolean
    }
  }
}
type Request =
  | Notice
  | { id: string; kind: "launcher" | "approvals" | "shortcut"; data: null }
  | { id: string; kind: "plugin"; data: Alias }
  | { id: string; kind: "view"; data: string }

function valid({ data }: Notice) {
  const plugin = getPluginDescriptor(data.pluginId)
  return (
    plugin?.enabled &&
    plugin.state === "active" &&
    plugin.generation === data.generation &&
    pluginWebGeneration(plugin) === data.webGeneration
  )
}
function fail(e: unknown) {
  notifyToast(feedbackFromError(e, "无法处理桌面请求，请重试。").message, {
    tone: "error",
  })
}
const receive = (id: string) => invoke<void>("desktop_received", { id })
const opening = new Set<string>()
type ShowPlugins = (enter: () => void) => void
async function view(item: Notice, showPlugins: ShowPlugins) {
  if (opening.has(item.id)) return
  opening.add(item.id)
  try {
    if (!valid(item)) throw new Error("提醒所属页面已变化，请从插件页查看。")
    const { pluginId, payload } = item.data
    await openNavigationTarget(
      { pluginId, pageId: payload.pageId, context: payload.context },
      item.data,
      showPlugins
    )
    // Workbench pages acknowledge a specific row once it has loaded.
    const page = getPluginDescriptor(pluginId)?.contributions.find(
      (item) => item.kind === "page" && item.id === payload.pageId
    )
    if (page?.host !== "workbench") await receive(item.id)
  } catch (e) {
    fail(e)
  } finally {
    opening.delete(item.id)
  }
}

export function useDesktopInbox(
  launcherReady: boolean,
  alias: (signal: AbortSignal, data: Alias) => Promise<void>,
  shortcuts: () => void,
  showPlugins: ShowPlugins
) {
  const plugins = usePluginStore((s) => s.pluginsById)
  const [notices, setNotices] = useState<Notice[]>([])
  const redirect = useEffectEvent(alias)
  const show = useRef(showPlugins)
  const settings = useRef(shortcuts)
  const refresh = useRef<() => void>(() => {})
  const launcher = useEffectEvent(() => launcherReady)
  useEffect(() => {
    settings.current = shortcuts
    show.current = showPlugins
  }, [shortcuts, showPlugins])
  useEffect(() => {
    refresh.current()
  }, [plugins, launcherReady])
  useEffect(() => {
    if (!isTauri()) return
    const controller = new AbortController()
    const { signal } = controller
    const accepted = new Set<string>()
    let running = false,
      dirty = false
    const sync = async () => {
      if (signal.aborted) return
      if (running) {
        dirty = true
        return
      }
      running = true
      try {
        const items = await invoke<Request[]>("desktop_pending")
        if (signal.aborted) return
        for (const id of accepted)
          if (!items.some((i) => i.id === id)) accepted.delete(id)
        const notices = items.filter((i): i is Notice => i.kind === "notice")
        if (notices.length) {
          try {
            await readyPlugins(signal)
          } catch (error) {
            if (!signal.aborted) fail(error)
            notices.length = 0
          }
        }
        if (signal.aborted) return
        const active = notices.filter(valid)
        setNotices((old) =>
          old.length === active.length &&
          old.every((n, index) => n.id === active[index]?.id)
            ? old
            : active
        )
        for (const item of items) {
          if (signal.aborted) return
          if (item.kind === "notice") {
            if (!notices.length) continue
            const plugin = getPluginDescriptor(item.data.pluginId)
            if (!valid(item)) {
              if (
                !plugin ||
                !plugin.enabled ||
                plugin.generation > item.data.generation ||
                pluginWebGeneration(plugin) > item.data.webGeneration
              )
                await receive(item.id)
            }
            continue
          }
          if (accepted.has(item.id)) {
            await receive(item.id)
            continue
          }
          if (item.kind === "launcher" && !launcher()) continue
          if (item.kind === "launcher")
            window.dispatchEvent(new Event("moon-task-launcher"))
          if (item.kind === "approvals")
            window.dispatchEvent(new Event("moon-pending-approvals"))
          if (item.kind === "shortcut")
            notifyToast("部分全局快捷键不可用，请检查快捷键设置。", {
              tone: "warning",
              actions: (
                <Button size="sm" onClick={() => settings.current()}>
                  快捷键设置
                </Button>
              ),
            })
          if (item.kind === "plugin") await redirect(signal, item.data)
          if (item.kind === "view") {
            if (!notices.length && items.some((i) => i.kind === "notice"))
              continue
            const notice = active.find((i) => i.id === item.data)
            if (notice) await view(notice, show.current)
            else fail(new Error("提醒已失效，请从插件页查看。"))
          }
          if (!signal.aborted) {
            accepted.add(item.id)
            await receive(item.id)
          }
        }
      } catch (e) {
        if (!signal.aborted) fail(e)
      } finally {
        running = false
        if (dirty) {
          dirty = false
          void sync()
        }
      }
    }
    refresh.current = sync
    const stop = listen("moon://desktop-pending", () => void sync())
    void stop.then(sync).catch((e) => {
      if (!signal.aborted) {
        fail(e)
        void sync()
      }
    })
    window.addEventListener("focus", sync)
    return () => {
      refresh.current = () => {}
      controller.abort()
      window.removeEventListener("focus", sync)
      void stop.then((fn) => fn()).catch(() => {})
    }
  }, [])
  const current = notices[0]
  useEffect(() => {
    if (!current) return
    const { id, data } = current
    const key = "notice:" + id
    notifyToast(
      data.pluginId +
        " · " +
        data.payload.message +
        (notices.length > 1 ? "（另有 " + (notices.length - 1) + " 条）" : ""),
      {
        id: key,
        persistent: true,
        actions: (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void view(current, show.current)}
            >
              查看
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void receive(id)
                  .then(() =>
                    setNotices((old) => old.filter((i) => i.id !== id))
                  )
                  .catch(fail)
              }
            >
              关闭
            </Button>
          </>
        ),
      }
    )
    return () => {
      dismissToast(key)
    }
  }, [current, notices.length])
}

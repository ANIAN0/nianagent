import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type Clip = { id: string; text: string }
type Staged = Clip & { source: "staged"; createdAt: string }
type Snippet = Clip & {
  title: string
  group: string
  tags: string[]
  pinned: boolean
}
type Source = "system" | "local"
type Status = { source: Source; historyEnabled: boolean | null; epoch: number }

const invalidated = "moon://clipboard-invalidated"
const library = <T,>(operation: string, input: object = {}) =>
  invoke<T>("pet_panel_library", { operation, input })
const describeError = (error: unknown) =>
  typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : "操作失败，请重试。"

export function copyEfficiencyText(text: string) {
  return isTauri()
    ? invoke<void>("pet_clipboard_copy", { text })
    : navigator.clipboard.writeText(text)
}

function subscribeLibrary(
  event:
    | "staged.invalidated"
    | "snippet.invalidated"
    | "prefs.updated"
    | "clipboard.invalidated",
  update: (payload: unknown) => void
) {
  return listen<{
    type: string
    pluginId: string
    event: string
    payload?: unknown
  }>("moon://plugins-state", ({ payload }) => {
    if (
      payload?.type === "plugin-event" &&
      payload.pluginId === "resource-monitor" &&
      payload.event === event
    )
      update(payload.payload)
  })
}

let settingWatch = Promise.resolve<unknown>(undefined)
function setWatch(source: Source | null) {
  const next = settingWatch
    .catch(() => {})
    .then(() => invoke<Status>("pet_clipboard_watch", { source }))
  settingWatch = next
  return next
}

function useClipboard(refreshKey: number) {
  const [result, setResult] = useState<{
    status: Status
    items: Clip[]
    fallback: boolean
  }>()
  const [error, setError] = useState("")
  const [sourceRevision, setSourceRevision] = useState(0)
  useEffect(() => {
    let closed = false
    let running = false
    let pending = false
    let status: Status | undefined
    let fallback = false
    let selected: Source

    async function refresh() {
      if (closed || !status) return
      if (running) {
        pending = true
        return
      }
      running = true
      try {
        let items: Clip[]
        try {
          items =
            status.source === "system"
              ? await invoke<Clip[]>("pet_clipboard_list", {
                  epoch: status.epoch,
                })
              : (await library<{ items: Clip[] }>("clipboardLocalList")).items
        } catch (reason) {
          if (closed) return
          if (status.source !== "system") throw reason
          status = await setWatch("local")
          fallback = true
          if (closed) return
          items = (await library<{ items: Clip[] }>("clipboardLocalList")).items
        }
        if (!closed) {
          setResult({ status, items, fallback })
          setError("")
        }
      } catch (reason) {
        if (!closed) setError(describeError(reason))
      } finally {
        running = false
        if (pending) {
          pending = false
          void refresh()
        }
      }
    }

    const listener = listen(invalidated, () => void refresh())
    const local = subscribeLibrary(
      "clipboard.invalidated",
      () => void refresh()
    )
    void local.catch(() => {})
    const prefs = subscribeLibrary("prefs.updated", (value) => {
      if (
        closed ||
        !status ||
        !value ||
        typeof value !== "object" ||
        !("overlay" in value)
      )
        return
      const overlay = (
        value as {
          overlay?: { clipboardSource?: Source; clipboardLimit?: number }
        }
      ).overlay
      if (!overlay || (overlay.clipboardSource ?? "system") === selected) return
      setResult(undefined)
      setSourceRevision((revision) => revision + 1)
    })
    void prefs.catch(() => {})
    void (async () => {
      try {
        await Promise.all([listener, local, prefs])
        if (closed) return
        const { overlay } = await library<{
          overlay: { clipboardSource?: Source; clipboardLimit?: number }
        }>("prefsGet")
        if (closed) return
        selected = overlay.clipboardSource ?? "system"
        status = await setWatch(selected)
        fallback = selected === "system" && status.source === "local"
        await refresh()
      } catch (reason) {
        if (!closed) setError(describeError(reason))
      }
    })()
    return () => {
      closed = true
      void listener.then((stop) => stop()).catch(() => {})
      void local.then((stop) => stop()).catch(() => {})
      void prefs.then((stop) => stop()).catch(() => {})
      void setWatch(null).catch(() => {})
    }
  }, [refreshKey, sourceRevision])
  return { result, error }
}

function useLibrary<T>(
  operation: string,
  event: "staged.invalidated" | "snippet.invalidated",
  refreshKey: number
) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState("")
  useEffect(() => {
    let closed = false
    let revision = 0
    const refresh = async () => {
      const request = ++revision
      try {
        const result = await library<T>(operation)
        if (!closed && request === revision) {
          setData(result)
          setError("")
        }
      } catch (reason) {
        if (!closed && request === revision) setError(describeError(reason))
      }
    }
    const listener = subscribeLibrary(event, () => void refresh())
    void listener
      .then(() => {
        if (!closed) return refresh()
      })
      .catch((reason) => {
        if (!closed) setError(describeError(reason))
      })
    return () => {
      closed = true
      void listener.then((stop) => stop()).catch(() => {})
    }
  }, [operation, event, refreshKey])
  return { data, error }
}

function TextRow({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="pet-session-row items-start">
      <p
        className="line-clamp-4 min-w-0 flex-1 text-xs break-words whitespace-pre-wrap"
        title={text}
      >
        {text}
      </p>
      <div className="flex shrink-0 flex-col items-end gap-1">{children}</div>
    </div>
  )
}

function useAction() {
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true)
    setMessage("")
    try {
      await action()
      setMessage(success)
      return true
    } catch (error) {
      setMessage(describeError(error))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { message, busy, run }
}

export function ClipboardTab() {
  const [reload, setReload] = useState(0)
  const [reloadStaged, setReloadStaged] = useState(0)
  const [confirm, setConfirm] = useState<Source>()
  const clipboard = useClipboard(reload)
  const staged = useLibrary<{ items: Staged[] }>(
    "stagedList",
    "staged.invalidated",
    reloadStaged
  )
  const action = useAction()
  const snapshot = clipboard.result
  const source = snapshot?.status.source
  const local = source === "local"
  const entries = snapshot?.items ?? []
  const drafts = staged.data?.items ?? []

  function save(text: string) {
    return action.run(
      () =>
        library("snippetSave", {
          title: Array.from(text.trim().replace(/\s+/gu, " "))
            .slice(0, 44)
            .join(""),
          text,
          group: "",
          tags: [],
          pinned: false,
        }),
      "已存为常用文本"
    )
  }

  return (
    <div className="pet-panel-scroll min-h-0 flex-1 space-y-3 p-3">
      <section className="space-y-2" aria-label="剪贴板记录">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 className="text-xs font-medium">
            {!source
              ? "剪贴板记录"
              : local
                ? "本地剪贴板记录"
                : "Windows 剪贴板历史"}
          </h2>
          {source && (
            <Button
              size="xs"
              variant="ghost"
              disabled={action.busy || (!entries.length && local)}
              onClick={() => setConfirm(source)}
            >
              {local ? "清空本地记录" : "清空系统历史"}
            </Button>
          )}
        </div>
        {snapshot?.fallback && (
          <p className="text-xs text-muted-foreground">
            {snapshot.status.historyEnabled === false
              ? "Windows 剪贴板历史已关闭。"
              : "Windows 剪贴板历史暂不可读。"}
            <button
              type="button"
              className="ml-1 underline"
              onClick={() => setReload((value) => value + 1)}
            >
              重新检测
            </button>
          </p>
        )}
        {local && (
          <p className="text-xs text-muted-foreground">
            仅在此页签打开时记录新复制的文本。
          </p>
        )}
        {confirm && snapshot && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span>
              {confirm === "system"
                ? "清空 Windows 剪贴板历史？"
                : "清空 Moon 的本地剪贴板记录？"}
            </span>
            <Button
              size="xs"
              variant="destructive"
              disabled={action.busy || confirm !== source}
              onClick={() => {
                void action
                  .run(
                    () =>
                      confirm === "system"
                        ? invoke("pet_clipboard_clear", {
                            epoch: snapshot.status.epoch,
                          })
                        : library("clipboardLocalClear"),
                    "已清空"
                  )
                  .then((ok) => {
                    if (ok) setConfirm(undefined)
                  })
              }}
            >
              确认清空
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setConfirm(undefined)}
            >
              取消
            </Button>
          </div>
        )}
        {clipboard.error ? (
          <div role="status" className="text-xs">
            {clipboard.error}{" "}
            <Button
              size="xs"
              variant="outline"
              onClick={() => setReload((value) => value + 1)}
            >
              重试
            </Button>
          </div>
        ) : !snapshot ? (
          <p role="status" className="text-xs text-muted-foreground">
            正在读取剪贴板…
          </p>
        ) : (
          entries.length === 0 && (
            <p className="text-xs text-muted-foreground">暂无剪贴板记录</p>
          )
        )}
        {entries.map(({ id, text }) => (
          <TextRow key={id} text={text}>
            <button
              type="button"
              disabled={action.busy}
              className="pet-copy-action"
              onClick={() =>
                void action.run(() => copyEfficiencyText(text), "已复制")
              }
            >
              复制
            </button>
            <button
              type="button"
              disabled={action.busy}
              className="pet-copy-action"
              onClick={() => void save(text)}
            >
              存为常用文本
            </button>
          </TextRow>
        ))}
      </section>
      <section className="space-y-2 border-t pt-2" aria-label="暂存草稿">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium">暂存草稿</h2>
          {drafts.length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              disabled={action.busy}
              onClick={() => {
                if (window.confirm("清空本地暂存草稿？"))
                  void action.run(
                    () => library("stagedClear"),
                    "暂存草稿已清空"
                  )
              }}
            >
              清空暂存
            </Button>
          )}
        </div>
        {staged.error ? (
          <div role="status" className="text-xs">
            {staged.error}{" "}
            <Button
              size="xs"
              variant="outline"
              onClick={() => setReloadStaged((value) => value + 1)}
            >
              重试
            </Button>
          </div>
        ) : !staged.data ? (
          <p role="status" className="text-xs text-muted-foreground">
            正在读取暂存…
          </p>
        ) : (
          drafts.length === 0 && (
            <p className="text-xs text-muted-foreground">
              可从 Moon 对话输入框暂存草稿。
            </p>
          )
        )}
        {drafts.map(({ id, text }) => (
          <TextRow key={id} text={text}>
            <span className="text-[11px] text-muted-foreground">暂存</span>
            <button
              type="button"
              disabled={action.busy}
              className="pet-copy-action"
              onClick={() =>
                void action.run(() => copyEfficiencyText(text), "已复制")
              }
            >
              复制
            </button>
          </TextRow>
        ))}
      </section>
      {action.message && (
        <p
          role="status"
          className="sticky bottom-0 rounded bg-background p-1 text-xs"
        >
          {action.message}
        </p>
      )}
    </div>
  )
}

export function SnippetsTab() {
  const [query, setQuery] = useState("")
  const [group, setGroup] = useState<string>()
  const [reload, setReload] = useState(0)
  const { data, error } = useLibrary<{ items: Snippet[]; groups: string[] }>(
    "snippetList",
    "snippet.invalidated",
    reload
  )
  const action = useAction()
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean)
  const items =
    data?.items.filter(
      (item) =>
        (group === undefined || group === item.group) &&
        terms.every((term) =>
          [item.title, item.text, item.group, ...item.tags]
            .join("\n")
            .toLowerCase()
            .includes(term)
        )
    ) ?? []
  const groups = data?.groups ?? []
  return (
    <div className="pet-panel-scroll min-h-0 flex-1 space-y-2 p-3">
      <div className="flex gap-2">
        <Input
          aria-label="搜索常用文本"
          placeholder="搜索常用文本"
          className="h-8 min-w-0 text-xs"
          value={query}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label="分组"
          className="max-w-28 rounded-md border bg-background px-1.5 text-xs"
          value={group === undefined ? "all" : `group:${group}`}
          onChange={(event) =>
            setGroup(
              event.target.value === "all"
                ? undefined
                : event.target.value.slice(6)
            )
          }
        >
          <option value="all">全部分组</option>
          {groups.map((name) => (
            <option value={`group:${name}`} key={name}>
              {name || "未分组"}
            </option>
          ))}
        </select>
      </div>
      {error ? (
        <div role="status" className="text-xs">
          {error}{" "}
          <Button
            size="xs"
            variant="outline"
            onClick={() => setReload((value) => value + 1)}
          >
            重试
          </Button>
        </div>
      ) : !data ? (
        <p role="status" className="text-xs text-muted-foreground">
          正在读取常用文本…
        </p>
      ) : (
        items.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {data.items.length ? "没有匹配的常用文本" : "尚无常用文本"}
          </p>
        )
      )}
      {items.map((item) => (
        <section key={item.id} className="space-y-1">
          <h2 className="text-xs font-medium break-words">
            {item.pinned ? "置顶 · " : ""}
            {item.title}
          </h2>
          {(item.group || item.tags.length > 0) && (
            <p className="text-[11px] break-words text-muted-foreground">
              {[item.group, ...item.tags].filter(Boolean).join(" · ")}
            </p>
          )}
          <TextRow text={item.text}>
            <button
              type="button"
              disabled={action.busy}
              className="pet-copy-action"
              onClick={() =>
                void action.run(() => copyEfficiencyText(item.text), "已复制")
              }
            >
              复制
            </button>
          </TextRow>
        </section>
      ))}
      {action.message && (
        <p
          role="status"
          className="sticky bottom-0 rounded bg-background p-1 text-xs"
        >
          {action.message}
        </p>
      )}
    </div>
  )
}

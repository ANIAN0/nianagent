import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useRef, useState } from "react"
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

function useRowFeedback() {
  const [feedback, setFeedback] = useState<{ id: string; label: string }>()
  const timerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])
  function flash(id: string, label: string) {
    setFeedback({ id, label })
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setFeedback((cur) =>
        cur?.id === id && cur.label === label ? undefined : cur
      )
    }, 1400)
  }
  return { feedback, flash }
}

export function ClipboardTab() {
  const [view, setView] = useState<"clipboard" | "staged">("clipboard")
  const [reload, setReload] = useState(0)
  const [reloadStaged, setReloadStaged] = useState(0)
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState("")
  const clipboard = useClipboard(reload)
  const staged = useLibrary<{ items: Staged[] }>(
    "stagedList",
    "staged.invalidated",
    reloadStaged
  )
  const rowFeedback = useRowFeedback()

  const snapshot = clipboard.result
  const source = snapshot?.status.source
  const local = source === "local"
  const entries = snapshot?.items ?? []
  const drafts = staged.data?.items ?? []

  function selectView(next: typeof view) {
    if (next === view) return
    setView(next)
    setConfirmClear(false)
    setActionError("")
  }

  async function runAction(
    id: string,
    label: string,
    work: () => Promise<unknown>
  ) {
    setBusy(true)
    setActionError("")
    try {
      await work()
      rowFeedback.flash(id, label)
      return true
    } catch (error) {
      setActionError(describeError(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function clearCurrent() {
    setBusy(true)
    setActionError("")
    try {
      if (view === "staged") {
        await library("stagedClear")
      } else if (source === "system" && snapshot) {
        await invoke("pet_clipboard_clear", { epoch: snapshot.status.epoch })
      } else {
        await library("clipboardLocalClear")
      }
      setConfirmClear(false)
    } catch (error) {
      setActionError(describeError(error))
    } finally {
      setBusy(false)
    }
  }

  function saveAsSnippet(id: string, text: string) {
    void runAction(id, "已存为常用", () =>
      library("snippetSave", {
        title:
          Array.from(text.trim().replace(/\s+/gu, " ")).slice(0, 40).join("") ||
          "常用文本",
        text,
        group: "",
        tags: [],
        pinned: false,
      })
    )
  }

  const canClear =
    view === "staged"
      ? drafts.length > 0
      : Boolean(source) && (!local || entries.length > 0)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div
          className="inline-flex h-7 items-center rounded-lg p-0.5"
          style={{ backgroundColor: "var(--pet-surface-subtle)" }}
        >
          {(
            [
              { id: "clipboard", label: "剪贴板" },
              { id: "staged", label: "暂存草稿" },
            ] as const
          ).map((tab) => {
            const active = view === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => selectView(tab.id)}
                className="h-6 cursor-pointer rounded-md px-2.5 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: active
                    ? "var(--pet-surface-strong)"
                    : "transparent",
                  color: active ? "var(--pet-foreground)" : "var(--pet-muted)",
                }}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        {confirmClear ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void clearCurrent()}
              className="h-7 cursor-pointer rounded-lg px-2 text-[11px] font-medium text-white"
              style={{ backgroundColor: "var(--pet-destructive)" }}
            >
              确认清空
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="h-7 cursor-pointer rounded-lg px-2 text-[11px] font-medium"
              style={{
                backgroundColor: "var(--pet-surface-subtle)",
                color: "var(--pet-muted)",
              }}
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy || !canClear}
            onClick={() => setConfirmClear(true)}
            className="h-7 cursor-pointer rounded-lg px-2.5 text-[11px] font-medium transition-opacity disabled:cursor-default disabled:opacity-40"
            style={{
              backgroundColor: "var(--pet-surface-subtle)",
              color: "var(--pet-muted)",
            }}
          >
            清空
          </button>
        )}
      </div>

      {actionError && (
        <p
          role="status"
          className="mx-3 mb-2 rounded-lg px-2.5 py-1.5 text-[11px]"
          style={{
            color: "var(--pet-destructive)",
            backgroundColor: "var(--pet-surface-subtle)",
          }}
        >
          {actionError}
        </p>
      )}

      <div className="pet-panel-scroll flex-1 space-y-1.5 px-2.5 pb-2.5">
        {view === "clipboard" ? (
          <>
            {snapshot?.fallback && (
              <div
                className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px]"
                style={{
                  backgroundColor: "var(--pet-surface-subtle)",
                  color: "var(--pet-muted)",
                }}
              >
                <span>
                  {snapshot.status.historyEnabled === false
                    ? "系统剪贴板历史未开启，已切回本地记录"
                    : "系统剪贴板暂不可用，已切回本地记录"}
                </span>
                <button
                  type="button"
                  onClick={() => setReload((v) => v + 1)}
                  className="pet-copy-action"
                >
                  重试
                </button>
              </div>
            )}
            {clipboard.error ? (
              <div className="flex h-36 flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-xs" style={{ color: "var(--pet-muted)" }}>
                  {clipboard.error}
                </p>
                <button
                  type="button"
                  onClick={() => setReload((v) => v + 1)}
                  className="pet-copy-action"
                >
                  重试
                </button>
              </div>
            ) : !snapshot ? (
              <div
                className="flex h-36 items-center justify-center text-xs"
                style={{ color: "var(--pet-muted)" }}
              >
                正在读取剪贴板…
              </div>
            ) : entries.length === 0 ? (
              <div
                className="flex h-36 items-center justify-center text-xs"
                style={{ color: "var(--pet-muted)" }}
              >
                暂无剪贴板记录
              </div>
            ) : (
              entries.map(({ id, text }) => {
                const fb =
                  rowFeedback.feedback?.id === id
                    ? rowFeedback.feedback.label
                    : undefined
                return (
                  <div
                    key={id}
                    className="rounded-xl p-2.5 transition-colors"
                    style={{ backgroundColor: "var(--pet-surface-subtle)" }}
                  >
                    <p
                      className="line-clamp-4 text-xs leading-relaxed break-words whitespace-pre-wrap"
                      title={text}
                    >
                      {text}
                    </p>
                    <div className="mt-2 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        className="pet-copy-action"
                        onClick={() => saveAsSnippet(id, text)}
                      >
                        {fb === "已存为常用" ? "已存" : "存为常用"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className="pet-copy-action"
                        onClick={() =>
                          void runAction(id, "已复制", () =>
                            copyEfficiencyText(text)
                          )
                        }
                      >
                        {fb === "已复制" ? "已复制" : "复制"}
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </>
        ) : staged.error ? (
          <div className="flex h-36 flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="text-xs" style={{ color: "var(--pet-muted)" }}>
              {staged.error}
            </p>
            <button
              type="button"
              onClick={() => setReloadStaged((v) => v + 1)}
              className="pet-copy-action"
            >
              重试
            </button>
          </div>
        ) : !staged.data ? (
          <div
            className="flex h-36 items-center justify-center text-xs"
            style={{ color: "var(--pet-muted)" }}
          >
            正在读取暂存…
          </div>
        ) : drafts.length === 0 ? (
          <div
            className="flex h-36 items-center justify-center text-xs"
            style={{ color: "var(--pet-muted)" }}
          >
            暂无暂存草稿
          </div>
        ) : (
          drafts.map(({ id, text }) => {
            const fb =
              rowFeedback.feedback?.id === id
                ? rowFeedback.feedback.label
                : undefined
            return (
              <div
                key={id}
                className="rounded-xl p-2.5 transition-colors"
                style={{ backgroundColor: "var(--pet-surface-subtle)" }}
              >
                <p
                  className="line-clamp-4 text-xs leading-relaxed break-words whitespace-pre-wrap"
                  title={text}
                >
                  {text}
                </p>
                <div className="mt-2 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    className="pet-copy-action"
                    onClick={() =>
                      void runAction(id, "已复制", () =>
                        copyEfficiencyText(text)
                      )
                    }
                  >
                    {fb === "已复制" ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

export function SnippetsTab() {
  const [query, setQuery] = useState("")
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState("")
  const { data, error } = useLibrary<{ items: Snippet[]; groups: string[] }>(
    "snippetList",
    "snippet.invalidated",
    reload
  )
  const rowFeedback = useRowFeedback()
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean)
  const items =
    data?.items.filter((item) =>
      terms.every((term) => item.text.toLowerCase().includes(term))
    ) ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 py-2.5">
        <Input
          aria-label="搜索常用文本"
          placeholder="搜索常用文本…"
          className="h-8 min-w-0 rounded-lg text-xs"
          value={query}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {errorText && (
        <p
          role="status"
          className="mx-3 mb-2 rounded-lg px-2.5 py-1.5 text-[11px]"
          style={{
            color: "var(--pet-destructive)",
            backgroundColor: "var(--pet-surface-subtle)",
          }}
        >
          {errorText}
        </p>
      )}

      <div className="pet-panel-scroll flex-1 space-y-1.5 px-2.5 pb-2.5">
        {error ? (
          <div className="flex h-36 flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="text-xs" style={{ color: "var(--pet-muted)" }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => setReload((v) => v + 1)}
              className="pet-copy-action"
            >
              重试
            </button>
          </div>
        ) : !data ? (
          <div
            className="flex h-36 items-center justify-center text-xs"
            style={{ color: "var(--pet-muted)" }}
          >
            正在读取常用文本…
          </div>
        ) : items.length === 0 ? (
          <div
            className="flex h-36 items-center justify-center text-xs"
            style={{ color: "var(--pet-muted)" }}
          >
            {data.items.length ? "没有匹配的常用文本" : "暂无常用文本"}
          </div>
        ) : (
          items.map((item) => {
            const copied = rowFeedback.feedback?.id === item.id
            return (
              <div key={item.id} className="pet-session-row items-start">
                <p
                  className="line-clamp-4 min-w-0 flex-1 text-xs leading-relaxed break-words whitespace-pre-wrap"
                  title={item.text}
                >
                  {item.pinned && (
                    <span
                      className="mr-1.5 inline-block rounded px-1 py-0.5 text-[10px] font-medium"
                      style={{
                        backgroundColor: "var(--pet-surface-strong)",
                        color: "var(--pet-muted)",
                      }}
                    >
                      置顶
                    </span>
                  )}
                  {item.text}
                </p>
                <button
                  type="button"
                  disabled={busy}
                  className="pet-copy-action"
                  onClick={() => {
                    setBusy(true)
                    setErrorText("")
                    void copyEfficiencyText(item.text)
                      .then(
                        () => rowFeedback.flash(item.id, "已复制"),
                        (err) => setErrorText(describeError(err))
                      )
                      .finally(() => setBusy(false))
                  }}
                >
                  {copied ? "已复制" : "复制"}
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

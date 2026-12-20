import { invoke, isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { listenOverlayEvent } from "./pet-overlay-bridge"

type Clip = { id: string; text: string }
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
  event: "snippet.invalidated" | "prefs.updated" | "clipboard.invalidated",
  update: (payload: unknown) => void
) {
  return listenOverlayEvent((data) => {
    if (data.event === event) update(data.payload)
  })
}

let settingWatch = Promise.resolve<unknown>(undefined)
function setWatch(source: Source | null, current: () => boolean = () => true) {
  const next = settingWatch
    .catch(() => {})
    .then(() => {
      if (!current()) throw new Error("剪贴板来源已变更。")
      return invoke<Status>("pet_clipboard_watch", { source })
    })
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
    queueMicrotask(() => {
      if (closed) return
      setResult(undefined)
      setError("")
    })
    let pending = false
    let status: Status | undefined
    let fallback = false
    let selected: Source
    let limit: number | undefined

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
          status = await setWatch("local", () => !closed)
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
      if (!overlay) return
      if ((overlay.clipboardSource ?? "system") === selected) {
        if (limit !== overlay.clipboardLimit && status?.source === "local") {
          limit = overlay.clipboardLimit
          void refresh()
        }
        return
      }
      closed = true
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
        limit = overlay.clipboardLimit
        selected = overlay.clipboardSource ?? "system"
        status = await setWatch(selected, () => !closed)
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
  event: "snippet.invalidated",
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
  const [reload, setReload] = useState(0)
  const [clearEpoch, setClearEpoch] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState("")
  const clipboard = useClipboard(reload)
  const rowFeedback = useRowFeedback()

  const snapshot = clipboard.result
  const source = snapshot?.status.source
  const confirmClear =
    clearEpoch !== undefined && clearEpoch === snapshot?.status.epoch
  const local = source === "local"
  const entries = snapshot?.items ?? []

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
    if (!snapshot || !confirmClear) return
    setBusy(true)
    setActionError("")
    try {
      if (source === "system" && snapshot) {
        await invoke("pet_clipboard_clear", { epoch: snapshot.status.epoch })
      } else {
        await library("clipboardLocalClear")
      }
      setClearEpoch(undefined)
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

  const canClear = Boolean(source) && (!local || entries.length > 0)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <span className="text-[11px] font-medium text-muted-foreground">
          {local ? "本地剪贴板" : "系统剪贴板"}
        </span>

        {confirmClear ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="destructive"
              size="xs"
              disabled={busy}
              onClick={() => void clearCurrent()}
            >
              确认清空
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setClearEpoch(undefined)}
            >
              取消
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy || !canClear}
            onClick={() => setClearEpoch(snapshot?.status.epoch)}
          >
            清空
          </Button>
        )}
      </div>

      {actionError && (
        <div className="px-3 pb-2">
          <Alert variant="destructive" className="py-1.5">
            <AlertDescription className="text-xs">
              {actionError}
            </AlertDescription>
          </Alert>
        </div>
      )}

      <div className="pet-panel-scroll flex flex-1 flex-col gap-1.5 px-3 pb-2.5">
        {snapshot?.fallback && (
          <Alert variant="warning" className="py-1.5">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>
                {snapshot.status.historyEnabled === false
                  ? "系统剪贴板历史未开启，已切回本地记录"
                  : "系统剪贴板暂不可用，已切回本地记录"}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setReload((v) => v + 1)}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {clipboard.error ? (
          <Alert variant="destructive" className="my-2">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>{clipboard.error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setReload((v) => v + 1)}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : !snapshot ? (
          <div
            className="flex h-36 items-center justify-center gap-2 text-xs text-muted-foreground"
            role="status"
          >
            <Spinner className="size-3.5" />
            <span>正在读取剪贴板…</span>
          </div>
        ) : entries.length === 0 ? (
          <Empty className="min-h-36 py-6">
            <EmptyHeader>
              <EmptyDescription className="text-xs">
                暂无剪贴板记录
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          entries.map(({ id, text }) => {
            const fb =
              rowFeedback.feedback?.id === id
                ? rowFeedback.feedback.label
                : undefined
            return (
              <div
                key={id}
                className="rounded-xl border border-border/60 bg-muted/50 p-2.5 transition-colors"
              >
                <p
                  className="line-clamp-4 text-xs leading-relaxed break-words whitespace-pre-wrap"
                  title={text}
                >
                  {text}
                </p>
                <div className="mt-2 flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => saveAsSnippet(id, text)}
                  >
                    {fb === "已存为常用" ? "已存" : "存为常用"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void runAction(id, "已复制", () =>
                        copyEfficiencyText(text)
                      )
                    }
                  >
                    {fb === "已复制" ? "已复制" : "复制"}
                  </Button>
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
  const search = useRef<HTMLInputElement>(null)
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
        <InputGroup>
          <InputGroupInput
            ref={search}
            aria-label="搜索常用文本"
            placeholder="搜索常用文本…"
            className="text-xs"
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery("")
                  search.current?.focus()
                }}
              >
                <X />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
      </div>

      {errorText && (
        <div className="px-3 pb-2">
          <Alert variant="destructive" className="py-1.5">
            <AlertDescription className="text-xs">{errorText}</AlertDescription>
          </Alert>
        </div>
      )}

      <div className="pet-panel-scroll flex flex-1 flex-col gap-1.5 px-3 pb-2.5">
        {error ? (
          <Alert variant="destructive" className="my-2">
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>{error}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setReload((v) => v + 1)}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : !data ? (
          <div
            className="flex h-36 items-center justify-center gap-2 text-xs text-muted-foreground"
            role="status"
          >
            <Spinner className="size-3.5" />
            <span>正在读取常用文本…</span>
          </div>
        ) : items.length === 0 ? (
          <Empty className="min-h-36 py-6">
            <EmptyHeader>
              <EmptyDescription className="text-xs">
                {data.items.length ? "没有匹配的常用文本" : "暂无常用文本"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          items.map((item) => {
            const copied = rowFeedback.feedback?.id === item.id
            return (
              <div key={item.id} className="pet-session-row items-start">
                <p
                  id={`snippet-${item.id}`}
                  className="line-clamp-4 min-w-0 flex-1 text-xs leading-relaxed break-words whitespace-pre-wrap"
                  title={item.text}
                >
                  {item.pinned && (
                    <Badge
                      variant="secondary"
                      className="mr-1.5 px-1.5 py-0 text-[10px]"
                    >
                      置顶
                    </Badge>
                  )}
                  {item.text}
                </p>
                <Button
                  type="button"
                  aria-describedby={`snippet-${item.id}`}
                  variant="outline"
                  size="xs"
                  disabled={busy}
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
                </Button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

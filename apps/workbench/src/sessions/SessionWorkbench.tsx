"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Layers,
  RefreshCw,
  Search,
  Wrench,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert"
import { Badge } from "@/ui/badge"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"

type SessionSource = "moon" | "codex" | "antigravity"

interface SessionListItem {
  session_id: string
  source: SessionSource
  title: string
  project: string
  cwd: string
  updated_at: string
  turn_count: number
  partial_history: boolean
  snippet?: string
}

interface OutlineTurn {
  turn_index: number
  start_ordinal: number
  end_ordinal: number
  user_summary: string
  assistant_summary: string
  tool_counts: Record<string, number>
  has_error: boolean
}

interface SessionOutline {
  session_id: string
  source: SessionSource
  title: string
  project: string
  cwd: string
  started_at: string
  updated_at: string
  total_turns: number
  partial_history: boolean
  partial_reason?: string
  stale_refreshing?: boolean
  edited_files: Array<{
    path: string
    status: "confirmed" | "attempted" | "failed"
  }>
  artifacts: Array<{
    artifact_id: string
    name: string
    kind: string
    size_bytes: number
  }>
  turns: OutlineTurn[]
  next_cursor?: string
}

interface SessionMessage {
  ordinal: number
  turn_index: number
  role: "user" | "assistant"
  content: string
  char_length: number
  truncated: boolean
  body_cursor?: string
}

interface SessionToolCall {
  call_id: string
  call_index: number
  turn_index: number
  ordinal: number
  tool_name: string
  category: string
  input_summary: string
  status: "ok" | "error" | "unknown"
  result_bytes: number
}

interface TurnToolsPage {
  calls: SessionToolCall[]
  nextCursor?: string
  loading: boolean
  error?: string
}

const SOURCE_LABELS: Record<SessionSource, string> = {
  moon: "Moon",
  codex: "Codex",
  antigravity: "AGY",
}

function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000))
  if (diffSec < 60) return "刚刚"
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  return `${Math.floor(diffSec / 86400)} 天前`
}

export function SessionWorkbench({
  initialSessionId = "",
}: {
  initialSessionId?: string
}) {
  const [sourceFilter, setSourceFilter] = useState<SessionSource | "all">("all")
  const [query, setQuery] = useState("")
  const [sessions, setSessions] = useState<SessionListItem[]>([])
  const [listCursor, setListCursor] = useState<string | undefined>()
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<{
    code?: string
    message: string
  } | null>(null)

  const [selectedId, setSelectedId] = useState(initialSessionId)
  const [mobileShowDetail, setMobileShowDetail] = useState(
    Boolean(initialSessionId)
  )
  const [outline, setOutline] = useState<SessionOutline | null>(null)
  const [messages, setMessages] = useState<SessionMessage[]>([])
  const [msgCursor, setMsgCursor] = useState<string | undefined>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const detailRequest = useRef<AbortController | null>(null)
  const [outlinePageError, setOutlinePageError] = useState("")
  const [showOutlinePanel, setShowOutlinePanel] = useState(false)
  const [expandedTurnTools, setExpandedTurnTools] = useState<
    Record<number, TurnToolsPage>
  >({})
  const [toolDetails, setToolDetails] = useState<
    Record<
      string,
      {
        content: string
        detailCursor?: string
        truncated: boolean
        totalChars: number
        incomplete?: boolean
        incompleteReason?: string
        loadingMore?: boolean
        error?: string
      }
    >
  >({})
  const [artifactPreview, setArtifactPreview] = useState<{
    artifactId: string
    name: string
    content: string
    detailCursor?: string
    truncated: boolean
    totalChars: number
    incomplete?: boolean
    incompleteReason?: string
    loadingMore?: boolean
    error?: string
  } | null>(null)
  const [copiedKey, setCopiedKey] = useState("")

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const fetchList = useCallback(
    async (cursor?: string, append = false) => {
      if (!append) setListLoading(true)
      setListError(null)
      try {
        const params = new URLSearchParams({ limit: "20" })
        if (sourceFilter !== "all") params.set("source", sourceFilter)
        if (query.trim()) params.set("query", query.trim())
        if (cursor) params.set("cursor", cursor)
        const res = await fetch(`/api/sessions?${params.toString()}`)
        const data = (await res.json()) as {
          sessions?: SessionListItem[]
          next_cursor?: string
          error?: string
          code?: string
        }
        if (!res.ok) {
          setListError({
            code: data.code,
            message: data.error || `请求失败 (${res.status})`,
          })
          return
        }
        const nextItems = data.sessions ?? []
        setSessions((prev) => (append ? [...prev, ...nextItems] : nextItems))
        setListCursor(data.next_cursor)
        if (!append && !selectedId && nextItems.length > 0) {
          setSelectedId(nextItems[0].session_id)
        }
      } catch (err) {
        setListError({
          message: err instanceof Error ? err.message : String(err),
        })
      } finally {
        setListLoading(false)
      }
    },
    [sourceFilter, query, selectedId]
  )

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchList(undefined, false)
    }, 180)
    return () => clearTimeout(timer)
  }, [sourceFilter, query, fetchList])

  const loadSessionDetail = useCallback(async (id: string) => {
    if (!id) return
    detailRequest.current?.abort()
    const controller = new AbortController()
    detailRequest.current = controller
    const { signal } = controller
    setOutlinePageError("")
    setOutline(null)
    setDetailLoading(true)
    setDetailError(null)
    setExpandedTurnTools({})
    setToolDetails({})
    setArtifactPreview(null)
    try {
      const enc = encodeURIComponent(id)
      const [outRes, msgRes] = await Promise.all([
        fetch(`/api/sessions/${enc}/outline?limit=60`, { signal }),
        fetch(`/api/sessions/${enc}/messages?limit=20&max_chars_per_message=4000`, { signal }),
      ])
      const outData = (await outRes.json()) as SessionOutline & {
        error?: string
        code?: string
      }
      if (signal.aborted) return
      if (!outRes.ok) {
        setOutline(null)
        setMessages([])
        setDetailError(outData.error || `读取失败 (${outRes.status})`)
        return
      }
      const msgData = (await msgRes.json()) as {
        messages?: SessionMessage[]
        next_cursor?: string
        error?: string
      }
      if (signal.aborted) return
      if (!msgRes.ok) throw new Error(msgData.error || `读取消息失败 (${msgRes.status})`)
      setOutline(outData)
      setMessages(msgData.messages ?? [])
      setMsgCursor(msgData.next_cursor)
    } catch (err) {
      if (!signal.aborted) setDetailError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!signal.aborted) setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedId) return
    const timer = setTimeout(() => {
      void loadSessionDetail(selectedId)
    }, 0)
    return () => {
      clearTimeout(timer)
      detailRequest.current?.abort()
    }
  }, [selectedId, loadSessionDetail])

  const lastVisibleTurn = messages.at(-1)?.turn_index ?? 0
  const outlineCursor = outline?.next_cursor
  const needsOutlinePage = outline?.session_id === selectedId &&
    (showOutlinePanel || lastVisibleTurn > (outline.turns.at(-1)?.turn_index ?? 0))

  useEffect(() => {
    if (!needsOutlinePage || !outlineCursor || outlinePageError) return
    const controller = new AbortController()
    const params = new URLSearchParams({ limit: "60", cursor: outlineCursor })
    const readPage = async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(selectedId)}/outline?${params}`, {
          signal: controller.signal,
        })
        const page = await res.json() as SessionOutline & { error?: string }
        if (!res.ok) throw new Error(page.error || `读取大纲失败 (${res.status})`)
        if (controller.signal.aborted) return
        setOutline(prev => prev?.session_id === page.session_id && prev.next_cursor === outlineCursor
          ? { ...page, turns: prev.turns.concat(page.turns),
              artifacts: prev.artifacts.concat(page.artifacts),
              edited_files: prev.edited_files.concat(page.edited_files) }
          : prev)
      } catch (err) {
        if (!controller.signal.aborted) setOutlinePageError(err instanceof Error ? err.message : String(err))
      }
    }
    void readPage()
    return () => controller.abort()
  }, [selectedId, outlineCursor, needsOutlinePage, outlinePageError])

  const loadMoreMessages = async () => {
    if (!selectedId || !msgCursor) return
    const enc = encodeURIComponent(selectedId)
    const res = await fetch(
      `/api/sessions/${enc}/messages?cursor=${encodeURIComponent(msgCursor)}&max_chars_per_message=4000`
    )
    if (!res.ok) return
    const data = (await res.json()) as {
      messages?: SessionMessage[]
      next_cursor?: string
    }
    setMessages((prev) => [...prev, ...(data.messages ?? [])])
    setMsgCursor(data.next_cursor)
  }

  const expandBodyCursor = async (ordinal: number, bodyCursor: string) => {
    if (!selectedId) return
    const enc = encodeURIComponent(selectedId)
    const res = await fetch(
      `/api/sessions/${enc}/messages?body_cursor=${encodeURIComponent(bodyCursor)}&max_chars_per_message=6000`
    )
    if (!res.ok) return
    const data = (await res.json()) as { messages?: SessionMessage[] }
    const part = data.messages?.[0]
    if (!part) return
    setMessages((prev) =>
      prev.map((m) =>
        m.ordinal === ordinal
          ? {
              ...m,
              content: m.content + part.content,
              truncated: part.truncated,
              body_cursor: part.body_cursor,
            }
          : m
      )
    )
  }

  const toggleTurnTools = async (turnIndex: number, more = false) => {
    const current = expandedTurnTools[turnIndex]
    if (current?.loading) return
    if (current && !more) {
      setExpandedTurnTools((prev) => {
        const next = { ...prev }
        delete next[turnIndex]
        return next
      })
      return
    }
    const signal = detailRequest.current?.signal
    if (!selectedId || !signal || signal.aborted) return
    const params = new URLSearchParams({ turn_index: String(turnIndex), limit: "50" })
    if (current?.nextCursor) params.set("cursor", current.nextCursor)
    const calls = current?.calls ?? []
    setExpandedTurnTools(prev => ({ ...prev, [turnIndex]: { ...current, calls, loading: true, error: undefined } }))
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(selectedId)}/tools?${params}`, { signal })
      const page = await res.json() as { tool_calls: SessionToolCall[]; next_cursor?: string; error?: string }
      if (!res.ok) throw new Error(page.error || `读取工具调用失败 (${res.status})`)
      if (!signal.aborted) setExpandedTurnTools(prev => ({
        ...prev, [turnIndex]: { calls: calls.concat(page.tool_calls), nextCursor: page.next_cursor, loading: false },
      }))
    } catch (err) {
      if (!signal.aborted) setExpandedTurnTools(prev => ({
        ...prev, [turnIndex]: { ...current, calls, loading: false, error: err instanceof Error ? err.message : String(err) },
      }))
    }
  }

  const loadToolDetail = async (callId: string, cursor?: string) => {
    if (!selectedId) return
    if (!cursor && toolDetails[callId]) {
      setToolDetails((prev) => {
        const next = { ...prev }
        delete next[callId]
        return next
      })
      return
    }
    if (cursor) {
      setToolDetails((prev) =>
        prev[callId]
          ? { ...prev, [callId]: { ...prev[callId], loadingMore: true, error: undefined } }
          : prev
      )
    }
    const params = new URLSearchParams({
      target_type: "tool_call",
      call_id: callId,
      max_chars: "8000",
    })
    if (cursor) params.set("detail_cursor", cursor)
    const res = await fetch(
      `/api/sessions/${encodeURIComponent(selectedId)}/detail?${params.toString()}`
    )
    const data = (await res.json()) as {
      content?: string
      detail_cursor?: string
      truncated?: boolean
      total_chars?: number
      incomplete?: boolean
      incomplete_reason?: string
      error?: string
    }
    setToolDetails((prev) => {
      const existing = prev[callId]
      if (!res.ok) {
        return {
          ...prev,
          [callId]: {
            content: existing?.content || data.error || "无法读取工具详情",
            detailCursor: existing?.detailCursor,
            truncated: Boolean(existing?.truncated),
            totalChars: existing?.totalChars ?? 0,
            incomplete: existing?.incomplete,
            incompleteReason: existing?.incompleteReason,
            loadingMore: false,
            error: data.error || "无法读取工具详情",
          },
        }
      }
      const nextContent =
        cursor && existing
          ? existing.content + (data.content ?? "")
          : data.content || "(空)"
      return {
        ...prev,
        [callId]: {
          content: nextContent,
          detailCursor: data.detail_cursor,
          truncated: Boolean(data.truncated),
          totalChars: data.total_chars ?? nextContent.length,
          incomplete: Boolean(data.incomplete || existing?.incomplete),
          incompleteReason:
            data.incomplete_reason || existing?.incompleteReason,
          loadingMore: false,
        },
      }
    })
  }

  const loadArtifact = async (
    artifactId: string,
    name: string,
    cursor?: string
  ) => {
    if (!selectedId) return
    if (cursor) {
      setArtifactPreview((prev) =>
        prev && prev.artifactId === artifactId
          ? { ...prev, loadingMore: true, error: undefined }
          : prev
      )
    }
    const params = new URLSearchParams({
      target_type: "artifact",
      artifact_id: artifactId,
      max_chars: "12000",
    })
    if (cursor) params.set("detail_cursor", cursor)
    const res = await fetch(
      `/api/sessions/${encodeURIComponent(selectedId)}/detail?${params.toString()}`
    )
    const data = (await res.json()) as {
      content?: string
      detail_cursor?: string
      truncated?: boolean
      total_chars?: number
      incomplete?: boolean
      incomplete_reason?: string
      error?: string
    }
    setArtifactPreview((prev) => {
      const same = prev && prev.artifactId === artifactId ? prev : null
      if (!res.ok) {
        return {
          artifactId,
          name,
          content: same?.content || data.error || "无法读取产物正文",
          detailCursor: same?.detailCursor,
          truncated: Boolean(same?.truncated),
          totalChars: same?.totalChars ?? 0,
          incomplete: same?.incomplete,
          incompleteReason: same?.incompleteReason,
          loadingMore: false,
          error: data.error || "无法读取产物正文",
        }
      }
      const nextContent =
        cursor && same ? same.content + (data.content ?? "") : data.content || ""
      return {
        artifactId,
        name,
        content: nextContent,
        detailCursor: data.detail_cursor,
        truncated: Boolean(data.truncated),
        totalChars: data.total_chars ?? nextContent.length,
        incomplete: Boolean(data.incomplete || same?.incomplete),
        incompleteReason: data.incomplete_reason || same?.incompleteReason,
        loadingMore: false,
      }
    })
  }

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-background text-foreground md:flex-row">
      {/* Left Sidebar (Master view on mobile when mobileShowDetail is false) */}
      <aside
        className={`${
          mobileShowDetail ? "hidden md:flex" : "flex"
        } min-h-0 w-full flex-1 flex-col border-b bg-card md:h-full md:w-80 md:flex-none md:shrink-0 md:border-r md:border-b-0 lg:w-96`}
      >
        <div className="flex flex-col gap-2.5 border-b p-3">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-sm font-semibold tracking-tight">跨工具会话</h1>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void fetchList(undefined, false)}
              title="刷新列表"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题或对话内容…"
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(["all", "moon", "codex", "antigravity"] as const).map((src) => (
              <Button
                key={src}
                size="sm"
                variant={sourceFilter === src ? "default" : "outline"}
                className="h-6 px-2 text-xs"
                onClick={() => setSourceFilter(src)}
              >
                {src === "all" ? "全部" : SOURCE_LABELS[src]}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {listError && (
            <Alert className="mb-2">
              <AlertTitle>
                {listError.code === "module_disabled"
                  ? "会话工作台已停用"
                  : "读取失败"}
              </AlertTitle>
              <AlertDescription className="text-xs">
                {listError.message}
              </AlertDescription>
            </Alert>
          )}
          {listLoading ? (
            <div className="space-y-2 p-2 text-xs text-muted-foreground">
              加载会话列表中…
            </div>
          ) : sessions.length === 0 ? (
            <div className="p-4 text-center text-xs text-muted-foreground">
              {query.trim() ? "没有匹配的会话" : "暂无可展示的会话"}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {sessions.map((item) => {
                const active = item.session_id === selectedId
                return (
                  <div
                    key={item.session_id}
                    onClick={() => {
                      setSelectedId(item.session_id)
                      setMobileShowDetail(true)
                    }}
                    className={`group flex cursor-pointer flex-col gap-1 rounded-lg border p-2.5 transition-colors ${
                      active
                        ? "border-primary/40 bg-accent"
                        : "border-transparent hover:bg-accent/50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="line-clamp-2 text-xs font-medium leading-snug">
                        {item.title}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void copyText(item.session_id, `list:${item.session_id}`)
                        }}
                        className="shrink-0 rounded p-1 text-muted-foreground opacity-70 hover:bg-background hover:opacity-100"
                        title="复制规范会话 ID"
                      >
                        {copiedKey === `list:${item.session_id}` ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {SOURCE_LABELS[item.source]}
                      </Badge>
                      <span className="truncate">{item.project || "-"}</span>
                      <span className="ml-auto shrink-0">
                        {relativeTime(item.updated_at)}
                      </span>
                    </div>
                    {item.snippet && (
                      <div className="line-clamp-2 text-[11px] text-muted-foreground">
                        {item.snippet}
                      </div>
                    )}
                  </div>
                )
              })}
              {listCursor && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1 w-full text-xs"
                  onClick={() => void fetchList(listCursor, true)}
                >
                  加载更多
                </Button>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Main Content (Detail view on mobile when mobileShowDetail is true) */}
      <main
        className={`${
          mobileShowDetail ? "flex" : "hidden md:flex"
        } min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
      >
        {!selectedId ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
            从左侧选择一条会话以查看大纲、对话与产物。
          </div>
        ) : detailLoading ? (
          <div className="flex flex-1 flex-col">
            <div className="flex items-center border-b px-3 py-2 md:hidden">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMobileShowDetail(false)}
              >
                <ArrowLeft className="mr-1 h-4 w-4" />
                返回列表
              </Button>
            </div>
            <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
              正在加载会话详情…
            </div>
          </div>
        ) : detailError ? (
          <div className="flex flex-1 flex-col">
            <div className="flex items-center border-b px-3 py-2 md:hidden">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMobileShowDetail(false)}
              >
                <ArrowLeft className="mr-1 h-4 w-4" />
                返回列表
              </Button>
            </div>
            <div className="p-6">
              <Alert>
                <AlertTitle>无法读取会话</AlertTitle>
                <AlertDescription>
                  {detailError}
                  <Button size="sm" variant="outline" onClick={() => void loadSessionDetail(selectedId)}>重新读取</Button>
                </AlertDescription>
              </Alert>
            </div>
          </div>
        ) : outline ? (
          <>
            {/* Top Metadata Bar */}
            <header className="flex flex-col gap-2 border-b bg-card/60 px-4 py-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="-ml-2 shrink-0 px-2 md:hidden"
                  onClick={() => setMobileShowDetail(false)}
                  title="返回会话列表"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span className="sr-only">返回列表</span>
                </Button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{SOURCE_LABELS[outline.source]}</Badge>
                    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
                      {outline.title}
                    </h2>
                    {outline.partial_history && (
                      <Badge variant="secondary" className="text-[10px]">
                        部分历史 ({outline.partial_reason})
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="break-all font-mono text-[11px]">
                      {outline.session_id}
                    </span>
                    {outline.cwd && (
                      <span className="break-all">· {outline.cwd}</span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void copyText(outline.session_id, "top:id")}
                >
                  {copiedKey === "top:id" ? (
                    <Check className="mr-1 h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="mr-1 h-3.5 w-3.5" />
                  )}
                  复制 ID
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void copyText(
                      `请通过 session-workbench 读取会话 ${outline.session_id} 的大纲与结论`,
                      "top:prompt"
                    )
                  }
                >
                  {copiedKey === "top:prompt" ? (
                    <Check className="mr-1 h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="mr-1 h-3.5 w-3.5" />
                  )}
                  复制交接短句
                </Button>
                <Button
                  size="sm"
                  variant={showOutlinePanel ? "default" : "outline"}
                  onClick={() => setShowOutlinePanel((v) => !v)}
                >
                  <Layers className="mr-1 h-3.5 w-3.5" />
                  大纲与产物 ({outline.total_turns})
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void loadSessionDetail(outline.session_id)}
                  title="刷新当前会话"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>
            </header>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* L1/L2/L3 Conversation Stream */}
              <div className="flex-1 overflow-y-auto p-4 md:p-6">
                <div className="mx-auto flex max-w-4xl flex-col gap-4">
                  {outlinePageError && (
                    <Alert><AlertDescription>
                      {outlinePageError}
                      <Button size="sm" variant="ghost" onClick={() => void loadSessionDetail(selectedId)}>重新读取会话</Button>
                    </AlertDescription></Alert>
                  )}
                  {messages.map((msg) => {
                    const turnInfo = outline.turns.find(
                      (t) => t.turn_index === msg.turn_index
                    )
                    const isTurnEnd =
                      turnInfo && turnInfo.end_ordinal === msg.ordinal
                    const toolTotal = turnInfo
                      ? Object.values(turnInfo.tool_counts).reduce(
                          (a, b) => a + b,
                          0
                        )
                      : 0
                    const turnTools = expandedTurnTools[msg.turn_index]

                    return (
                      <div key={msg.ordinal} className="flex flex-col gap-2">
                        <div
                          className={`rounded-xl border p-3.5 ${
                            msg.role === "user"
                              ? "bg-muted/40"
                              : "bg-card"
                          }`}
                        >
                          <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                            <span className="font-medium uppercase">
                              {msg.role === "user" ? "User" : "Assistant"} · #
                              {msg.ordinal}
                            </span>
                            <span>Turn {msg.turn_index}</span>
                          </div>
                          <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                            {msg.content}
                          </div>
                          {msg.truncated && msg.body_cursor && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="mt-2 h-7 text-xs"
                              onClick={() =>
                                void expandBodyCursor(
                                  msg.ordinal,
                                  msg.body_cursor!
                                )
                              }
                            >
                              继续读取剩余正文 ({msg.char_length} 字符)
                            </Button>
                          )}
                        </div>

                        {isTurnEnd && toolTotal > 0 && (
                          <div className="pl-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 gap-1.5 text-xs text-muted-foreground"
                              onClick={() => void toggleTurnTools(msg.turn_index)}
                            >
                              {turnTools ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                              <Wrench className="h-3 w-3" />
                              <span>本轮工具调用 ({toolTotal})</span>
                            </Button>
                            {turnTools && (
                              <div className="mt-1.5 flex flex-col gap-1.5 border-l pl-3">
                                {turnTools.calls.map((tc) => (
                                  <div
                                    key={tc.call_id}
                                    className="rounded-lg border bg-card/70 p-2 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5">
                                        <Badge
                                          variant="outline"
                                          className="h-4 px-1 text-[10px]"
                                        >
                                          {tc.category}
                                        </Badge>
                                        <span className="font-mono font-medium">
                                          {tc.tool_name}
                                        </span>
                                        <Badge
                                          variant={
                                            tc.status === "error"
                                              ? "destructive"
                                              : "secondary"
                                          }
                                          className="h-4 px-1 text-[10px]"
                                        >
                                          {tc.status}
                                        </Badge>
                                      </div>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="h-6 px-2 text-[11px]"
                                        onClick={() =>
                                          void loadToolDetail(tc.call_id)
                                        }
                                      >
                                        {toolDetails[tc.call_id]
                                          ? "收起详情"
                                          : "查看 L3 详情"}
                                      </Button>
                                    </div>
                                    <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                                      {tc.input_summary}
                                    </div>
                                    {toolDetails[tc.call_id] && (
                                      <div className="mt-2 flex flex-col gap-1.5">
                                        {toolDetails[tc.call_id].incomplete && (
                                          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                                            源内容不完整
                                            {toolDetails[tc.call_id]
                                              .incompleteReason
                                              ? ` (${toolDetails[tc.call_id].incompleteReason})`
                                              : ""}
                                          </div>
                                        )}
                                        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/60 p-2 font-mono text-[11px]">
                                          {toolDetails[tc.call_id].content}
                                        </pre>
                                        {toolDetails[tc.call_id].error && (
                                          <div className="text-[11px] text-destructive">
                                            {toolDetails[tc.call_id].error}
                                          </div>
                                        )}
                                        {toolDetails[tc.call_id].truncated &&
                                          toolDetails[tc.call_id]
                                            .detailCursor && (
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <span className="text-[11px] text-muted-foreground">
                                                已显示{" "}
                                                {
                                                  toolDetails[tc.call_id]
                                                    .content.length
                                                }{" "}
                                                /{" "}
                                                {
                                                  toolDetails[tc.call_id]
                                                    .totalChars
                                                }{" "}
                                                字符
                                              </span>
                                              <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 px-2 text-[11px]"
                                                disabled={
                                                  toolDetails[tc.call_id]
                                                    .loadingMore
                                                }
                                                onClick={() =>
                                                  void loadToolDetail(
                                                    tc.call_id,
                                                    toolDetails[tc.call_id]
                                                      .detailCursor
                                                  )
                                                }
                                              >
                                                {toolDetails[tc.call_id]
                                                  .loadingMore
                                                  ? "加载中…"
                                                  : "继续加载 L3 详情"}
                                              </Button>
                                            </div>
                                          )}
                                      </div>
                                    )}
                                  </div>
                                ))}
                                {turnTools.error && <span role="alert">{turnTools.error}</span>}
                                {(turnTools.loading || turnTools.nextCursor || turnTools.error) && (
                                  <Button size="sm" variant="outline" disabled={turnTools.loading}
                                    onClick={() => void toggleTurnTools(msg.turn_index, true)}>
                                    {turnTools.loading ? "加载中…" : turnTools.error ? "重试" : "加载后续工具调用"}
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}

                  {msgCursor && (
                    <Button
                      variant="outline"
                      onClick={() => void loadMoreMessages()}
                    >
                      加载后续消息
                    </Button>
                  )}
                </div>
              </div>

              {/* Optional Right Drawer: L0 Outline, Edited Files & Artifacts */}
              {showOutlinePanel && (
                <aside className="w-80 shrink-0 overflow-y-auto border-l bg-card p-3 lg:w-96">
                  <div className="flex flex-col gap-4">
                    {outline.artifacts.length > 0 && (
                      <section className="flex flex-col gap-1.5">
                        <div className="text-xs font-semibold">
                          产物文档 ({outline.artifacts.length})
                        </div>
                        {outline.artifacts.map((art) => (
                          <Button
                            key={art.artifact_id}
                            size="sm"
                            variant="outline"
                            className="h-auto justify-start py-1.5 text-left text-xs"
                            onClick={() =>
                              void loadArtifact(art.artifact_id, art.name)
                            }
                          >
                            <FileText className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{art.name}</span>
                          </Button>
                        ))}
                      </section>
                    )}

                    {artifactPreview && (
                      <section className="flex flex-col gap-1.5 rounded-lg border bg-background p-2.5">
                        <div className="flex items-center justify-between text-xs font-semibold">
                          <span className="truncate">{artifactPreview.name}</span>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-5 px-1.5 text-[11px]"
                            onClick={() => setArtifactPreview(null)}
                          >
                            关闭
                          </Button>
                        </div>
                        {artifactPreview.incomplete && (
                          <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                            产物内容不完整
                            {artifactPreview.incompleteReason
                              ? ` (${artifactPreview.incompleteReason})`
                              : ""}
                          </div>
                        )}
                        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-[11px]">
                          {artifactPreview.content}
                        </pre>
                        {artifactPreview.error && (
                          <div className="text-[11px] text-destructive">
                            {artifactPreview.error}
                          </div>
                        )}
                        {artifactPreview.truncated &&
                          artifactPreview.detailCursor && (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] text-muted-foreground">
                                已显示 {artifactPreview.content.length} /{" "}
                                {artifactPreview.totalChars} 字符
                              </span>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-6 px-2 text-[11px]"
                                disabled={artifactPreview.loadingMore}
                                onClick={() =>
                                  void loadArtifact(
                                    artifactPreview.artifactId,
                                    artifactPreview.name,
                                    artifactPreview.detailCursor
                                  )
                                }
                              >
                                {artifactPreview.loadingMore
                                  ? "加载中…"
                                  : "继续加载产物"}
                              </Button>
                            </div>
                          )}
                      </section>
                    )}

                    {outline.edited_files.length > 0 && (
                      <section className="flex flex-col gap-1.5">
                        <div className="text-xs font-semibold">
                          改动文件 ({outline.edited_files.length})
                        </div>
                        <div className="flex flex-col gap-1">
                          {outline.edited_files.map((f) => (
                            <div
                              key={f.path}
                              className="flex items-center justify-between gap-2 rounded border px-2 py-1 text-[11px]"
                            >
                              <span className="truncate font-mono">{f.path}</span>
                              <Badge
                                variant={
                                  f.status === "failed"
                                    ? "destructive"
                                    : f.status === "confirmed"
                                      ? "default"
                                      : "secondary"
                                }
                                className="h-4 shrink-0 px-1 text-[10px]"
                              >
                                {f.status}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    <section className="flex flex-col gap-1.5">
                      <div className="text-xs font-semibold">
                        轮次大纲 ({outline.turns.length}/{outline.total_turns})
                      </div>
                      {outline.turns.map((t) => (
                        <div
                          key={t.turn_index}
                          className="rounded border p-2 text-xs"
                        >
                          <div className="font-medium">Turn {t.turn_index}</div>
                          <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                            {t.user_summary || "-"}
                          </div>
                        </div>
                      ))}
                    </section>
                  </div>
                </aside>
              )}
            </div>
          </>
        ) : null}
      </main>
    </div>
  )
}

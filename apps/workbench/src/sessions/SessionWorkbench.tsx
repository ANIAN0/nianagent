"use client"
import { useEffect, useRef, useState } from "react"
import { Search, RefreshCw, Star } from "lucide-react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import type {
  LibraryEdit,
  LibraryItem,
  LibraryView,
  TranscriptPage,
} from "./library-types"
import { displayTime, localUrl, readJson } from "./library-client"
import { TranscriptReader } from "./TranscriptReader"

const defaults = {
  q: "",
  source: "",
  project: "",
  since: "",
  view: "all" as LibraryView,
}
type Filters = typeof defaults
type Result = {
  firstPage?: TranscriptPage
  items: LibraryItem[]
  next: string | null
  indexing: boolean
  sync: { source: string; lastScanAt: string; lastError: string }[]
}
const labels: Record<string, string> = {
  moon: "Moon",
  codex: "Codex",
  antigravity: "Antigravity",
}

function fromUrl() {
  const p = new URLSearchParams(location.search)
  return {
    q: p.get("q") || "",
    source: p.get("source") || "",
    project: p.get("project") || "",
    since: p.get("since") || "",
    view: (p.get("view") === "starred"
      ? "starred"
      : p.get("view") === "hidden"
        ? "hidden"
        : "all") as LibraryView,
  }
}
function filterParams(f: Filters) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(f)) if (v && v !== "all") p.set(k, v)
  return p
}
export function SessionWorkbench({
  initialSessionId = "",
}: {
  initialSessionId?: string
}) {
  const [filters, setFilters] = useState(defaults)
  const [ready, setReady] = useState(false)
  const [selected, select] = useState(initialSessionId)
  const [anchor, setAnchor] = useState(1)
  const [mobile, setMobile] = useState(!!initialSessionId)
  const [result, setResult] = useState<Result>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [rev, refresh] = useState(0)
  const [batch, setBatch] = useState(false)
  const [checked, check] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const selection = useRef(initialSessionId)
  const explicit = useRef(!!initialSessionId)
  const scroll = useRef<HTMLDivElement>(null)
  const restoreScroll = useRef(0)

  function navigate(id: string, n: number, f: Filters, replace = false) {
    const params = filterParams(f)
    if (n > 1) params.set("message", String(n))
    const dest = localUrl(
      "/sessions" + (id ? "/" + encodeURIComponent(id) : ""),
      params
    )
    if (dest !== location.pathname + location.search) {
      if (!replace)
        history.replaceState(
          { ...history.state, libraryScroll: scroll.current?.scrollTop ?? 0 },
          ""
        )
      if (replace) history.replaceState(history.state, "", dest)
      else
        history.pushState(
          { libraryScroll: scroll.current?.scrollTop ?? 0 },
          "",
          dest
        )
    }
    selection.current = id
    select(id)
    setAnchor(n)
  }
  useEffect(() => {
    const restore = () => {
      const id = decodeURIComponent(location.pathname.split("/")[2] || "")
      explicit.current = !!id
      selection.current = id
      select(id)
      setMobile(!!id)
      setAnchor(
        Math.max(
          1,
          Number(new URLSearchParams(location.search).get("message")) || 1
        )
      )
      setFilters(fromUrl())
      restoreScroll.current = history.state?.libraryScroll || 0
      check([])
      setReady(true)
    }
    restore()
    window.addEventListener("popstate", restore)
    return () => window.removeEventListener("popstate", restore)
  }, [])
  function filter(patch: Partial<Filters>) {
    const f = { ...filters, ...patch }
    explicit.current = false
    restoreScroll.current = 0
    navigate("", 1, f, true)
    setFilters(f)
    setMobile(false)
    check([])
    setResult(undefined)
  }
  useEffect(() => {
    if (!ready) return
    request.current?.abort()
    const c = new AbortController()
    request.current = c
    let retry: ReturnType<typeof setTimeout>
    async function load() {
      setLoading(true)
      setError("")
      try {
        const params = filterParams(filters)
        if (!explicit.current && matchMedia("(min-width: 768px)").matches)
          params.set("open", "first")
        const data = await readJson<Result>(
          localUrl("/api/sessions/library", params),
          { signal: c.signal }
        )
        if (c.signal.aborted) return
        setResult(data)
        if (
          !explicit.current &&
          !data.items.some((i) => i.id === selection.current)
        ) {
          const first = matchMedia("(min-width: 768px)").matches
            ? data.items[0]
            : undefined
          navigate(first?.id || "", first?.hit || 1, filters, true)
        }
        if (restoreScroll.current && scroll.current) {
          const pos = restoreScroll.current
          restoreScroll.current = 0
          requestAnimationFrame(() => {
            if (scroll.current) scroll.current.scrollTop = pos
          })
        }
        if (!data.items.length && data.indexing)
          retry = setTimeout(() => void load(), 2500)
      } catch (e) {
        if (!c.signal.aborted) setError(String(e))
      } finally {
        if (!c.signal.aborted) setLoading(false)
      }
    }
    const timer = setTimeout(
      () => void load(),
      filters.q || filters.project ? 180 : 0
    )
    return () => {
      clearTimeout(timer)
      clearTimeout(retry)
      c.abort()
    }
  }, [ready, filters, rev])
  async function more() {
    if (!result?.next || loading) return
    const signal = request.current?.signal
    const params = filterParams(filters)
    params.set("cursor", result.next)
    setLoading(true)
    try {
      const data = await readJson<Result>(
        localUrl("/api/sessions/library", params),
        { signal }
      )
      if (!signal?.aborted)
        setResult({ ...data, items: [...result.items, ...data.items] })
    } catch (e) {
      if (!signal?.aborted) setError(String(e))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }
  async function update(ids: string[], change: LibraryEdit) {
    await readJson(localUrl("/api/sessions/library"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids, change }),
    })
    if (change.field === "pin") return
    if (
      (change.field === "hidden" ||
        (change.field === "starred" && filters.view === "starred")) &&
      ids.includes(selection.current)
    ) {
      explicit.current = false
      navigate("", 1, filters, true)
      setMobile(false)
    }
    refresh((v) => v + 1)
  }
  async function bulk(action: "md" | "starred" | "hidden") {
    if (!checked.length || saving) return
    setSaving(true)
    try {
      if (action === "md") {
        const r = await fetch(
          localUrl(
            "/api/sessions/library",
            new URLSearchParams({ export: "md" })
          ),
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ids: checked }),
          }
        )
        if (!r.ok) throw new Error((await r.json()).error)
        const url = URL.createObjectURL(await r.blob())
        const a = document.createElement("a")
        a.href = url
        a.download = "会话选集.md"
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
      } else
        await update(checked, {
          field: action,
          value:
            action === "starred"
              ? filters.view !== "starred"
              : filters.view !== "hidden",
        })
      check([])
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="flex h-dvh min-w-0 overflow-hidden bg-background text-foreground">
      <aside
        className={
          (mobile ? "hidden md:flex" : "flex") +
          " min-h-0 w-full flex-col border-r bg-card md:w-80 md:shrink-0 xl:w-[22rem]"
        }
      >
        <div className="space-y-3 border-b px-4 py-4">
          <div className="flex items-center justify-between">
            <h1 className="text-lg font-semibold">会话记录</h1>
            <Button
              size="sm"
              variant="ghost"
              aria-label="刷新列表"
              onClick={() => refresh((v) => v + 1)}
            >
              <RefreshCw size={15} />
            </Button>
          </div>
          <div className="relative">
            <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="搜索标题或对话内容"
              aria-label="搜索全部会话"
              value={filters.q}
              onChange={(e) => filter({ q: e.target.value })}
            />
          </div>
          <div className="flex gap-1">
            {(
              [
                ["all", "全部"],
                ["starred", "收藏"],
                ["hidden", "已隐藏"],
              ] as const
            ).map(([v, label]) => (
              <Button
                key={v}
                size="sm"
                variant={filters.view === v ? "default" : "ghost"}
                aria-pressed={filters.view === v}
                onClick={() => filter({ view: v })}
              >
                {label}
              </Button>
            ))}
          </div>
          <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">
              筛选
              {[
                filters.source && labels[filters.source],
                filters.project,
                filters.since,
              ]
                .filter(Boolean)
                .map((x) => " · " + x)
                .join("")}
            </summary>
            <div className="mt-2 grid gap-2">
              <select
                aria-label="来源"
                value={filters.source}
                onChange={(e) => filter({ source: e.target.value })}
              >
                <option value="">所有来源</option>
                {Object.entries(labels).map(([v, l]) => (
                  <option value={v} key={v}>
                    {l}
                  </option>
                ))}
              </select>
              <Input
                placeholder="项目或目录"
                aria-label="项目或目录"
                value={filters.project}
                onChange={(e) => filter({ project: e.target.value })}
              />
              <label className="text-xs">
                更新自{" "}
                <input
                  type="date"
                  value={filters.since}
                  onChange={(e) => filter({ since: e.target.value })}
                />
              </label>
              <button
                className="text-left text-xs"
                onClick={() => filter(defaults)}
              >
                清除筛选
              </button>
            </div>
          </details>
        </div>
        <div className="flex items-center justify-between px-4 py-2 text-xs text-muted-foreground">
          <details>
            <summary>{result?.indexing ? "正在同步历史" : "索引状态"}</summary>
            {result?.sync.map((s) => (
              <div key={s.source}>
                {labels[s.source]} · {s.lastError || displayTime(s.lastScanAt)}
              </div>
            ))}
          </details>
          <button
            onClick={() => {
              setBatch(!batch)
              check([])
            }}
          >
            {batch ? "结束多选" : "多选"}
          </button>
        </div>
        {batch && (
          <div className="flex flex-wrap gap-2 px-4 pb-2 text-xs">
            <span>已选 {checked.length}</span>
            {(["starred", "hidden", "md"] as const).map((a, i) => (
              <button
                disabled={!checked.length || saving}
                onClick={() => void bulk(a)}
                key={a}
              >
                {
                  [
                    filters.view === "starred" ? "取消收藏" : "收藏",
                    filters.view === "hidden" ? "恢复" : "隐藏",
                    "导出 Markdown",
                  ][i]
                }
              </button>
            ))}
          </div>
        )}
        {error && (
          <div role="alert" className="p-3 text-sm">
            {error} <button onClick={() => refresh((v) => v + 1)}>重试</button>
          </div>
        )}
        <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {loading && !result && (
            <p role="status" className="p-3 text-sm">
              正在读取会话索引…
            </p>
          )}
          {result && !result.items.length && (
            <p className="p-3 text-sm">
              {result.indexing
                ? "暂未找到会话，索引正在更新…"
                : "没有匹配的会话"}
            </p>
          )}
          {result?.items.map((s) => (
            <div key={s.id} className="flex items-center">
              {batch && (
                <input
                  aria-label={"选择 " + s.title}
                  type="checkbox"
                  checked={checked.includes(s.id)}
                  onChange={(e) =>
                    check((v) =>
                      e.target.checked
                        ? [...v, s.id]
                        : v.filter((id) => id !== s.id)
                    )
                  }
                />
              )}
              <button
                type="button"
                aria-current={s.id === selected ? "page" : undefined}
                onClick={() => {
                  explicit.current = true
                  navigate(s.id, s.hit || 1, filters)
                  setMobile(true)
                }}
                className={
                  "flex min-w-0 flex-1 flex-col gap-1 rounded-lg border-l-2 px-3 py-3 text-left hover:bg-muted " +
                  (s.id === selected
                    ? "border-primary bg-accent"
                    : "border-transparent")
                }
              >
                <span className="line-clamp-2 text-sm font-semibold">
                  {s.starred ? <Star className="mr-1 inline size-3" /> : null}
                  {s.title}
                </span>
                {s.preview && s.preview !== s.title && (
                  <span className="line-clamp-1 text-xs text-muted-foreground">
                    {s.preview}
                  </span>
                )}
                <span className="flex w-full min-w-0 gap-2 text-xs text-muted-foreground">
                  <span>{labels[s.source]}</span>
                  <span className="flex-1 truncate">{s.project}</span>
                  <time>{displayTime(s.updated)}</time>
                </span>
              </button>
            </div>
          ))}
          {result?.next && (
            <Button
              size="sm"
              variant="ghost"
              disabled={loading}
              onClick={() => void more()}
            >
              更多会话
            </Button>
          )}
        </div>
      </aside>
      <main
        className={
          (mobile ? "flex" : "hidden md:flex") +
          " min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        {selected ? (
          <TranscriptReader
            key={selected + ":" + anchor}
            id={selected}
            anchor={anchor}
            initialPage={
              result?.firstPage?.session.id === selected &&
              anchor === (result.items[0]?.hit || 1)
                ? result.firstPage
                : undefined
            }
            onBack={() => {
              explicit.current = false
              navigate("", 1, filters)
              setMobile(false)
            }}
            onEdit={(id, change) => update([id], change)}
          />
        ) : (
          <div className="m-auto p-6 text-sm text-muted-foreground">
            选择一条会话以阅读对话
          </div>
        )}
      </main>
    </div>
  )
}

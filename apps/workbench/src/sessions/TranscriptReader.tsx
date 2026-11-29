"use client"
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { renderTranscriptMarkdown } from "@/workbench/markdown-renderer"
import type { LibraryEdit, TranscriptPage } from "./library-types"
import { displayTime, localUrl, readJson } from "./library-client"
const Activity = lazy(() =>
  import("./SessionActivity").then((m) => ({ default: m.SessionActivity }))
)
const Body = memo(function Body({
  text,
  query = "",
}: {
  text: string
  query?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const html = useMemo(
    () => ({ __html: renderTranscriptMarkdown(text) }),
    [text]
  )
  useEffect(() => {
    const el = root.current
    if (!el) return
    const buttons = Array.from(el.querySelectorAll("pre"), (pre) => {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "text-xs text-muted-foreground"
      button.textContent = "复制代码"
      button.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent || "")
          button.textContent = "已复制"
        } catch {
          button.textContent = "复制失败"
        }
      }
      pre.before(button)
      return button
    })
    const marks: HTMLElement[] = []
    if (query) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      while (walker.nextNode()) nodes.push(walker.currentNode as Text)
      const needle = query.toLocaleLowerCase()
      for (const node of nodes) {
        const original = node.data,
          lower = original.toLocaleLowerCase()
        let idx = lower.indexOf(needle)
        if (idx < 0) continue
        const fragment = document.createDocumentFragment()
        let from = 0
        while (idx >= 0) {
          fragment.append(original.slice(from, idx))
          const mark = document.createElement("mark")
          mark.textContent = original.slice(idx, idx + needle.length)
          marks.push(mark)
          fragment.append(mark)
          from = idx + needle.length
          idx = lower.indexOf(needle, from)
        }
        fragment.append(original.slice(from))
        node.replaceWith(fragment)
      }
    }
    return () => {
      buttons.forEach((b) => b.remove())
      marks.forEach((m) => m.replaceWith(m.textContent || ""))
      el.normalize()
    }
  }, [html, query])
  return (
    <div
      ref={root}
      className="v2-comment-md min-w-0 text-[15px] leading-7 break-words"
      dangerouslySetInnerHTML={html}
    />
  )
})

export function TranscriptReader({
  id,
  anchor,
  initialPage,
  onBack,
  onEdit,
}: {
  id: string
  anchor: number
  initialPage?: TranscriptPage
  onBack: () => void
  onEdit: (id: string, change: LibraryEdit) => Promise<void>
}) {
  const [page, setPage] = useState<TranscriptPage | undefined>(initialPage)
  const [start, setStart] = useState(anchor)
  const [find, setFind] = useState("")
  const [search, setSearch] = useState("")
  const [rev, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [activity, setActivity] = useState(false)
  const [edit, setEdit] = useState(false)
  const [alias, setAlias] = useState("")
  const [follow, setFollow] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const req = useRef<AbortController | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const end = useRef(false)
  const seed = useRef(initialPage)
  const path = "/api/sessions/library"
  function exportUrl(format: string) {
    return localUrl(
      path,
      new URLSearchParams({
        id,
        export: format,
        mode: expanded ? "all" : "focus",
      })
    )
  }
  useEffect(() => () => req.current?.abort(), [])
  useEffect(() => {
    const t = setTimeout(() => setSearch(find.trim()), 200)
    return () => clearTimeout(t)
  }, [find])
  useEffect(() => {
    if (seed.current && !rev && start === anchor && !search && !expanded) return
    seed.current = undefined
    req.current?.abort()
    const c = new AbortController()
    req.current = c
    const params = new URLSearchParams({
      id,
      start: String(start),
      find: search,
      mode: expanded ? "all" : "focus",
    })
    if (end.current) params.set("latest", "1")
    setBusy(true)
    setError("")
    void readJson<TranscriptPage>(localUrl(path, params), { signal: c.signal })
      .then((p) => {
        if (c.signal.aborted) return
        setPage(p)
        requestAnimationFrame(() => {
          if (!c.signal.aborted && scroll.current)
            scroll.current.scrollTop = end.current
              ? scroll.current.scrollHeight
              : 0
        })
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message)
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false)
      })
    return () => {
      c.abort()
      req.current?.abort()
    }
  }, [id, path, start, anchor, search, rev, expanded])
  useEffect(() => {
    if (!follow) return
    const t = setInterval(() => {
      if (!document.hidden) {
        end.current = true
        refresh((v) => v + 1)
      }
    }, 12000)
    return () => clearInterval(t)
  }, [follow])
  function jump(n: number) {
    const url = new URL(location.href)
    url.searchParams.set("message", String(n))
    history.replaceState(history.state, "", url)
    end.current = false
    setFollow(false)
    setStart(n)
    refresh((v) => v + 1)
  }
  async function more() {
    if (!page?.next || busy) return
    const c = new AbortController()
    req.current?.abort()
    req.current = c
    setBusy(true)
    try {
      const p = await readJson<TranscriptPage>(
        localUrl(
          path,
          new URLSearchParams({
            id,
            start: String(page.next),
            revision: page.revision,
            mode: expanded ? "all" : "focus",
            find: search,
          })
        ),
        { signal: c.signal }
      )
      if (!c.signal.aborted)
        setPage({ ...p, messages: [...page.messages, ...p.messages] })
    } catch (e) {
      if (!c.signal.aborted) setError(String(e))
    } finally {
      if (!c.signal.aborted) setBusy(false)
    }
  }
  async function change(op: LibraryEdit) {
    try {
      await onEdit(id, op)
      if (op.field === "pin")
        setPage(
          (p) =>
            p && {
              ...p,
              messages: p.messages.map((m) =>
                m.ordinal === op.ordinal
                  ? { ...m, pinned: Number(op.value) }
                  : m
              ),
              pins: op.value
                ? [...new Set([...p.pins, op.ordinal])]
                : p.pins.filter((n) => n !== op.ordinal),
            }
        )
      else if (op.field === "alias") {
        setEdit(false)
        refresh((v) => v + 1)
      } else refresh((v) => v + 1)
    } catch (e) {
      setNotice(String(e))
    }
  }
  async function copy(s: string) {
    try {
      await navigator.clipboard.writeText(s)
      setNotice("已复制")
    } catch {
      setNotice("复制失败，请检查剪贴板权限。")
    }
  }
  async function fullBody(ordinal: number, copyOnly = false) {
    if (!page) return
    try {
      const { text } = await readJson<{ text: string }>(
        localUrl(
          path,
          new URLSearchParams({
            id,
            body: String(ordinal),
            revision: page.revision,
          })
        )
      )
      if (copyOnly) await copy(text)
      else
        setPage((p) =>
          p?.revision === page.revision
            ? {
                ...p,
                messages: p.messages.map((m) =>
                  m.ordinal === ordinal ? { ...m, text, clipped: 0 } : m
                ),
              }
            : p
        )
    } catch (e) {
      setNotice(String(e))
    }
  }
  const s = page?.session
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="border-b bg-card px-4 py-3 md:px-6">
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            variant="ghost"
            onClick={onBack}
            className="md:hidden"
          >
            返回列表
          </Button>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-muted-foreground">
              {s
                ? [s.source, s.project, displayTime(s.updated)]
                    .filter(Boolean)
                    .join(" · ")
                : "会话"}
            </div>
            <h2
              className="mt-1 truncate text-lg font-semibold"
              title={s?.title}
            >
              {s?.title || "正在读取对话…"}
            </h2>
          </div>
          {s && (
            <details className="relative">
              <summary className="cursor-pointer rounded-md border px-3 py-1.5 text-sm">
                更多操作
              </summary>
              <div className="absolute right-0 z-20 grid w-48 gap-1 rounded-md border bg-card p-2 shadow-md">
                <button
                  onClick={() => {
                    setAlias(s.alias)
                    setEdit(true)
                  }}
                >
                  设置别名
                </button>
                <button
                  onClick={() =>
                    void change({ field: "starred", value: !s.starred })
                  }
                >
                  {s.starred ? "取消收藏" : "收藏会话"}
                </button>
                <button
                  onClick={() =>
                    void change({ field: "hidden", value: !s.hidden })
                  }
                >
                  {s.hidden ? "恢复会话" : "从列表隐藏"}
                </button>
                <a download href={exportUrl("md")}>
                  导出 Markdown
                </a>
                <a download href={exportUrl("html")}>
                  导出离线 HTML
                </a>
                <button
                  onClick={() =>
                    void copy(
                      location.origin + "/sessions/" + encodeURIComponent(id)
                    )
                  }
                >
                  复制会话链接
                </button>
                <button onClick={() => void copy(id)}>复制 ID</button>
                <button
                  onClick={() =>
                    void copy(
                      "请通过 session-workbench 读取会话 " +
                        id +
                        " 的大纲与结论"
                    )
                  }
                >
                  复制交接短句
                </button>
              </div>
            </details>
          )}
        </div>
        {edit && (
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void change({ field: "alias", value: alias })
            }}
          >
            <Input
              aria-label="会话别名"
              maxLength={120}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
            />
            <Button type="submit" size="sm">
              保存
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setEdit(false)}
            >
              取消
            </Button>
          </form>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={activity ? "outline" : "default"}
            onClick={() => setActivity(false)}
          >
            对话
          </Button>
          <Button
            size="sm"
            variant={activity ? "default" : "outline"}
            onClick={() => setActivity(true)}
          >
            大纲、工具与产物
          </Button>
          {s?.partial ? (
            <span className="text-xs">部分历史 · {page?.partialReason}</span>
          ) : null}
        </div>
      </header>
      {notice && (
        <button
          role="status"
          onClick={() => setNotice("")}
          className="bg-muted p-2 text-sm"
        >
          {notice}
        </button>
      )}
      {activity ? (
        <Suspense fallback={<p className="p-4">正在读取执行详情…</p>}>
          <Activity selectedId={id} />
        </Suspense>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs">
            <Input
              className="h-8 w-40"
              placeholder="在对话中查找"
              aria-label="在对话中查找"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
            {search && page && (
              <>
                <span>{page.matches.length} 处匹配</span>
                <button
                  disabled={!page.matches.length}
                  onClick={() =>
                    jump(
                      page.matches.filter((n) => n < start).at(-1) ??
                        page.matches.at(-1)!
                    )
                  }
                >
                  上一处
                </button>
                <button
                  disabled={!page.matches.length}
                  onClick={() =>
                    jump(page.matches.find((n) => n > start) ?? page.matches[0])
                  }
                >
                  下一处
                </button>
              </>
            )}
            <select
              aria-label="按提问跳转"
              className="max-w-48"
              value=""
              onChange={(e) => jump(Number(e.target.value))}
            >
              <option value="">按提问跳转</option>
              {page?.prompts.map((p, i) => (
                <option key={p.ordinal} value={p.ordinal}>
                  {i + 1}. {p.label}
                </option>
              ))}
            </select>
            {!!page?.pins.length && (
              <select
                aria-label="已固定消息"
                value=""
                onChange={(e) => jump(Number(e.target.value))}
              >
                <option value="">已固定消息</option>
                {page.pins.map((n) => (
                  <option value={n} key={n}>
                    消息 #{n}
                  </option>
                ))}
              </select>
            )}
            <label>
              <input
                type="checkbox"
                checked={expanded}
                onChange={(e) => setExpanded(e.target.checked)}
              />{" "}
              显示过程记录
            </label>
            <label>
              <input
                type="checkbox"
                checked={follow}
                onChange={(e) => {
                  setFollow(e.target.checked)
                  if (e.target.checked) {
                    end.current = true
                    refresh((v) => v + 1)
                  }
                }}
              />{" "}
              跟随最新
            </label>
          </div>
          {error && (
            <div role="alert" className="p-3 text-sm">
              {error}{" "}
              <button onClick={() => refresh((v) => v + 1)}>重新读取</button>
            </div>
          )}
          <div
            ref={scroll}
            className="min-h-0 flex-1 overflow-auto px-4 py-5 md:px-8"
            aria-busy={busy}
          >
            <div className="mx-auto max-w-3xl">
              {start > 1 && (
                <Button variant="ghost" size="sm" onClick={() => jump(1)}>
                  从头阅读
                </Button>
              )}
              {busy && !page && <p role="status">正在读取已索引的对话…</p>}
              {page?.messages.map((m, i) => (
                <article
                  key={m.ordinal}
                  className={
                    "mb-4 rounded-lg px-4 py-3 " +
                    (m.role === "user" ? "border bg-muted/55" : "bg-card") +
                    (search && page.matches.includes(m.ordinal)
                      ? " ring-2 ring-primary/50"
                      : "")
                  }
                >
                  {(i === 0 || page.messages[i - 1].turn !== m.turn) && (
                    <div className="mb-2 text-xs text-muted-foreground">
                      第 {m.turn} 轮
                    </div>
                  )}
                  <div className="mb-2 flex items-center gap-2 text-xs">
                    <strong>{m.role === "user" ? "用户" : "助手"}</strong>
                    <time
                      className="text-muted-foreground"
                      dateTime={m.timestamp}
                    >
                      {displayTime(m.timestamp)}
                    </time>
                    <button
                      className="ml-auto text-muted-foreground"
                      onClick={() =>
                        void (m.clipped
                          ? fullBody(m.ordinal, true)
                          : copy(m.text))
                      }
                    >
                      复制
                    </button>
                    <button
                      aria-pressed={!!m.pinned}
                      onClick={() =>
                        void change({
                          field: "pin",
                          ordinal: m.ordinal,
                          revision: page.revision,
                          value: !m.pinned,
                        })
                      }
                    >
                      {m.pinned ? "取消固定" : "固定"}
                    </button>
                  </div>
                  {m.role === "user" &&
                  !m.text.includes("## My request") &&
                  /^(# AGENTS\.md instructions|<environment_context>|<task-notification>)/i.test(
                    m.text
                  ) ? (
                    <details open={expanded || undefined}>
                      <summary className="cursor-pointer text-sm">
                        会话上下文
                      </summary>
                      <Body text={m.text} query={search} />
                    </details>
                  ) : m.activity ? (
                    <span className="text-sm text-muted-foreground">
                      执行过程 · 可在「大纲、工具与产物」查看
                    </span>
                  ) : !expanded &&
                    !search &&
                    m.role === "assistant" &&
                    page.messages[i + 1]?.turn === m.turn &&
                    page.messages[i + 1]?.role === "assistant" ? (
                    <details>
                      <summary className="cursor-pointer truncate text-sm text-muted-foreground">
                        先前回复 · {m.text.slice(0, 80)}
                      </summary>
                      <Body text={m.text} query={search} />
                    </details>
                  ) : (
                    <Body text={m.text} query={search} />
                  )}
                  {!!m.clipped && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void fullBody(m.ordinal)}
                    >
                      展开完整正文
                    </Button>
                  )}
                  {!!m.tools?.length && (
                    <ul className="mt-2 border-l pl-3 text-xs text-muted-foreground">
                      {m.tools.map((tool, index) => (
                        <li key={index}>
                          {tool.name} ·{" "}
                          {tool.status === "error"
                            ? "失败"
                            : tool.status === "ok"
                              ? "完成"
                              : "已调用"}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
              {page && !page.messages.length && (
                <p className="text-sm text-muted-foreground">
                  此处暂无问答正文，可查看执行过程。
                </p>
              )}
              {page?.messages.at(-1)?.role === "user" && !page?.next && (
                <p className="text-sm text-muted-foreground">
                  尚无已索引的助手回复
                </p>
              )}
              {page?.next && (
                <Button
                  disabled={busy}
                  onClick={() => void more()}
                  variant="outline"
                >
                  {busy ? "正在读取…" : "继续阅读"}
                </Button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  )
}

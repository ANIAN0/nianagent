import { useEffect, useRef, useState } from "react"
import { Check, Copy, Search, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import {
  GUIDELINE_SPECIMENS,
  GUIDELINE_GROUPS,
  type GuidelineSpecimen,
  type SpecimenMode,
} from "./design-guidelines-data"
import { GuidelineSpecimenCanvas } from "./design-guidelines-specimens"
import "./design-guidelines-settings.css"

function normalize(text: string) {
  return text.toLowerCase().replace(/[\s，。！？、,.!?]+/g, "")
}

const entries = GUIDELINE_SPECIMENS.map((item) => ({
  item,
  fields: [
    [item.title],
    item.keywords.flatMap((words) => words.split(/\s+/)),
    [
      GUIDELINE_GROUPS.find((group) => group.id === item.group)?.label ?? "",
      item.summary,
    ],
    Object.values(item.compare),
  ].map((fields) => fields.map(normalize)),
}))

function search(query: string) {
  const terms = query
    .split(/[\s，。！？、,.!?]+/)
    .map(normalize)
    .filter(Boolean)
  const ranked = entries
    .flatMap(({ item, fields }) => {
      let score = 0
      for (const term of terms) {
        const index = fields.findIndex((values) =>
          values.some((value) => value.includes(term))
        )
        if (index >= 0) {
          score += fields.length - index
        } else if (
          fields[1].some(
            (phrase) => phrase.length >= 3 && term.includes(phrase)
          )
        ) {
          // A problem description can be embedded in a longer Chinese sentence.
          score += 0.5
        } else {
          return []
        }
      }
      return [{ item, score }]
    })
    .sort((a, b) => b.score - a.score)
  return GUIDELINE_GROUPS.map((group) => {
    const hits = ranked.filter(({ item }) => item.group === group.id)
    return {
      ...group,
      score: hits[0]?.score ?? 0,
      items: hits.map(({ item }) => item),
    }
  })
    .filter((group) => group.items.length)
    .sort((a, b) => b.score - a.score)
}

export function DesignGuidelinesSettings() {
  const [query, setQuery] = useState("")
  const [activeId, setActiveId] = useState<string>(GUIDELINE_SPECIMENS[0].id)
  const [copyError, setCopyError] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<SpecimenMode>("good")
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const matches = search(query)

  const activeItem =
    matches
      .flatMap((group) => group.items)
      .find((item) => item.id === activeId) ?? matches[0]?.items[0]

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const list = listRef.current
    const selected = list?.querySelector('[aria-current="true"]')
    if (!list || !selected) return
    const bounds = list.getBoundingClientRect()
    const row = selected.getBoundingClientRect()
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top
    else if (row.bottom > bounds.bottom)
      list.scrollTop += row.bottom - bounds.bottom
  }, [query, activeItem?.id])

  const changeQuery = (value: string) => {
    const next = search(value)
    const current = activeItem?.id ?? activeId
    const keep = next.some((group) =>
      group.items.some((item) => item.id === current)
    )
    setQuery(value)
    if (keep || !next.length) {
      setActiveId(current)
    } else {
      handleSelectItem(next[0].items[0].id)
    }
  }

  const handleSelectItem = (id: string) => {
    if (id === activeItem?.id) return
    setCopyError(null)
    setActiveId(id)
    setMode("good")
  }

  const handleCopyGuideline = async (item: GuidelineSpecimen) => {
    try {
      await navigator.clipboard.writeText(`${item.title}\n${item.summary}`)
      setCopyError(null)
      setCopiedId(item.id)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null)
      }, 1800)
    } catch {
      setCopiedId(null)
      setCopyError(item.id)
    }
  }

  return (
    <div className="vocab-page">
      <div className="vocab-inner">
        <header className="vocab-header">
          <h2>应用开发规范</h2>

          <InputGroup className="vocab-search-group w-46 shrink-0 rounded-full transition-[width] focus-within:w-54">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchInputRef}
              type="text"
              aria-label="筛选规范"
              value={query}
              placeholder="搜索问题或规范…"
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  changeQuery("")
                  event.currentTarget.blur()
                }
              }}
            />
            <InputGroupAddon align="inline-end">
              {query ? (
                <InputGroupButton
                  size="icon-xs"
                  aria-label="清空搜索"
                  onClick={() => {
                    changeQuery("")
                    searchInputRef.current?.focus()
                  }}
                >
                  <X />
                </InputGroupButton>
              ) : (
                <Kbd className="vocab-kbd" aria-hidden="true">
                  /
                </Kbd>
              )}
            </InputGroupAddon>
          </InputGroup>
        </header>

        <div className={activeItem ? "vocab-workspace" : "vocab-no-results"}>
          <nav className="vocab-index-wrap" aria-label="规范词条">
            <div ref={listRef} className="vocab-index-scroll">
              {matches.map(({ id, label, items }) => (
                <section
                  key={id}
                  className="vocab-index-list"
                  aria-label={label}
                >
                  <h3>{label}</h3>
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="vocab-term-btn"
                      aria-current={
                        activeItem?.id === item.id ? "true" : undefined
                      }
                      onClick={() => handleSelectItem(item.id)}
                    >
                      {item.title}
                    </button>
                  ))}
                </section>
              ))}
            </div>
            <select
              className="vocab-mobile-index"
              aria-label="选择规范"
              value={activeItem?.id ?? ""}
              onChange={(event) => handleSelectItem(event.target.value)}
            >
              {matches.map(({ id, label, items }) => (
                <optgroup key={id} label={label}>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </nav>

          <div className="vocab-detail">
            {activeItem ? (
              <article className="vocab-card" aria-live="polite">
                <div className="vocab-canvas">
                  <div className="vocab-canvas-bar">
                    <div
                      className="vocab-compare-toggle"
                      role="group"
                      aria-label="切换反例与规范效果"
                    >
                      <span
                        aria-hidden="true"
                        className="vocab-compare-thumb"
                        data-index={mode === "good" ? "1" : "0"}
                      />
                      <button
                        type="button"
                        className="vocab-compare-option"
                        aria-pressed={mode === "bad"}
                        onClick={() => setMode("bad")}
                      >
                        {activeItem.compare.badLabel}
                      </button>
                      <button
                        type="button"
                        className="vocab-compare-option"
                        aria-pressed={mode === "good"}
                        onClick={() => setMode("good")}
                      >
                        {activeItem.compare.goodLabel}
                      </button>
                    </div>
                  </div>

                  <GuidelineSpecimenCanvas
                    key={activeItem.id}
                    item={activeItem}
                    mode={mode}
                  />
                </div>

                <div className="vocab-copy">
                  <div className="vocab-copy-header">
                    <h3 className="vocab-detail-title">{activeItem.title}</h3>
                    <button
                      type="button"
                      className="vocab-copy-btn"
                      aria-label={
                        copiedId === activeItem.id ? "已复制" : "复制规范"
                      }
                      title={copiedId === activeItem.id ? "已复制" : "复制规范"}
                      onClick={() => void handleCopyGuideline(activeItem)}
                    >
                      {copiedId === activeItem.id ? (
                        <Check className="size-3.5 text-status-success" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </button>
                  </div>
                  {copyError === activeItem.id && (
                    <p role="alert" className="mt-2 text-xs text-destructive">
                      无法写入剪贴板，请重试或手动复制。
                    </p>
                  )}
                  <p className="vocab-detail-summary">{activeItem.summary}</p>
                </div>
              </article>
            ) : (
              <Empty className="min-h-60 border bg-card">
                <EmptyHeader>
                  <EmptyTitle>未找到匹配的规范词条</EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      changeQuery("")
                      searchInputRef.current?.focus()
                    }}
                  >
                    清空筛选
                  </Button>
                </EmptyContent>
              </Empty>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

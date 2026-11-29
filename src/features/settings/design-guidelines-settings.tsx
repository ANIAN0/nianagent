import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Copy, Search, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  GUIDELINE_GROUPS,
  GUIDELINE_SPECIMENS,
  type GuidelineGroupId,
  type GuidelineSpecimen,
  type SpecimenMode,
} from "./design-guidelines-data"
import { GuidelineSpecimenCanvas } from "./design-guidelines-specimens"
import "./design-guidelines-settings.css"

function matchesQuery(item: GuidelineSpecimen, rawQuery: string) {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return true
  return (
    item.title.toLowerCase().includes(query) ||
    item.summary.toLowerCase().includes(query) ||
    item.prompt.toLowerCase().includes(query) ||
    item.keywords.some((keyword) => keyword.toLowerCase().includes(query))
  )
}

export function DesignGuidelinesSettings() {
  const [activeGroup, setActiveGroup] = useState<GuidelineGroupId | null>(null)
  const [query, setQuery] = useState("")
  const [activeId, setActiveId] = useState<GuidelineSpecimen["id"]>(
    GUIDELINE_SPECIMENS[0].id
  )
  const [mode, setMode] = useState<SpecimenMode>("good")
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const indexScrollRef = useRef<HTMLDivElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const orderedItems = useMemo(() => {
    const filtered = GUIDELINE_SPECIMENS.filter((item) =>
      matchesQuery(item, query)
    )
    if (!activeGroup) return filtered
    const primary: GuidelineSpecimen[] = []
    const secondary: GuidelineSpecimen[] = []
    for (const item of filtered) {
      if (item.group === activeGroup) primary.push(item)
      else secondary.push(item)
    }
    return [...primary, ...secondary]
  }, [activeGroup, query])

  const activeItem = useMemo(() => {
    if (orderedItems.length === 0) return null
    return orderedItems.find((item) => item.id === activeId) ?? orderedItems[0]
  }, [activeId, orderedItems])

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

  const handleToggleGroup = (groupId: GuidelineGroupId) => {
    const nextGroup = activeGroup === groupId ? null : groupId
    setActiveGroup(nextGroup)
    if (nextGroup) {
      const firstMatch = GUIDELINE_SPECIMENS.find(
        (item) => item.group === nextGroup && matchesQuery(item, query)
      )
      if (firstMatch) {
        setActiveId(firstMatch.id)
        setMode("good")
      }
      indexScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: "smooth" })
    }
  }

  const handleSelectItem = (id: GuidelineSpecimen["id"]) => {
    setActiveId(id)
    setMode("good")
  }

  const handleCopyPrompt = async (item: GuidelineSpecimen) => {
    try {
      await navigator.clipboard.writeText(item.prompt)
      setCopiedId(item.id)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null)
      }, 1800)
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <div className="vocab-page">
      <div className="vocab-inner">
        <header className="vocab-header">
          <h2>应用开发规范</h2>
        </header>

        <div className="vocab-toolbar">
          <div className="vocab-jump" role="group" aria-label="按原则跳转">
            <span className="vocab-jump-label">跳转到</span>
            {GUIDELINE_GROUPS.map((group) => {
              const pressed = activeGroup === group.id
              return (
                <button
                  key={group.id}
                  type="button"
                  className="vocab-pill"
                  aria-pressed={pressed}
                  onClick={() => handleToggleGroup(group.id)}
                >
                  <span>{group.label}</span>
                  <span className="vocab-pill-clear" aria-hidden="true">
                    <X className="size-3" />
                  </span>
                </button>
              )
            })}
          </div>

          <label className="vocab-search" aria-label="筛选规范">
            <Search
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              placeholder="筛选规范…"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setQuery("")
                  event.currentTarget.blur()
                }
              }}
            />
            {query ? (
              <button
                type="button"
                aria-label="清空搜索"
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setQuery("")
                  searchInputRef.current?.focus()
                }}
              >
                <X className="size-3" />
              </button>
            ) : (
              <span className="vocab-kbd" aria-hidden="true">
                /
              </span>
            )}
          </label>
        </div>

        <div className="vocab-workspace">
          <div className="vocab-index-wrap">
            <div className="vocab-fade vocab-fade--top" aria-hidden="true" />
            <div ref={indexScrollRef} className="vocab-index-scroll">
              <div
                className="vocab-index-list"
                role="navigation"
                aria-label="规范词条"
              >
                {orderedItems.map((item) => {
                  const isActive = activeItem?.id === item.id
                  const isDimmed =
                    activeGroup !== null && item.group !== activeGroup
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="vocab-term-btn"
                      aria-current={isActive ? "true" : undefined}
                      data-dimmed={isDimmed ? "true" : undefined}
                      onClick={() => handleSelectItem(item.id)}
                    >
                      {item.title}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="vocab-fade vocab-fade--bottom" aria-hidden="true" />
          </div>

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

                  <div className="vocab-canvas-viewport">
                    <div key={activeItem.id} className="vocab-specimen-enter">
                      <GuidelineSpecimenCanvas id={activeItem.id} mode={mode} />
                    </div>
                  </div>

                  <div className="vocab-caption">
                    {mode === "bad"
                      ? activeItem.compare.badCaption
                      : activeItem.compare.goodCaption}
                  </div>
                </div>

                <div className="vocab-copy">
                  <h3 className="vocab-detail-title">{activeItem.title}</h3>
                  <p className="vocab-detail-summary">{activeItem.summary}</p>

                  <div className="vocab-prompt-row">
                    <div className="min-w-0 flex-1">
                      <div className="vocab-prompt-label">对 AI 说</div>
                      <p className="vocab-prompt-text">{activeItem.prompt}</p>
                    </div>
                    <button
                      type="button"
                      className="vocab-copy-btn"
                      aria-label={
                        copiedId === activeItem.id ? "已复制" : "复制提示词"
                      }
                      title={
                        copiedId === activeItem.id ? "已复制" : "复制提示词"
                      }
                      onClick={() => void handleCopyPrompt(activeItem)}
                    >
                      {copiedId === activeItem.id ? (
                        <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </article>
            ) : (
              <div className="vocab-empty">
                <p className="text-sm">未找到匹配的规范词条</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery("")
                    setActiveGroup(null)
                  }}
                >
                  清空筛选
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

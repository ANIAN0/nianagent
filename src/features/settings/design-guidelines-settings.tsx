import { useEffect, useMemo, useRef, useState } from "react"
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
    item.keywords.some((keyword) => keyword.toLowerCase().includes(query))
  )
}

export function DesignGuidelinesSettings() {
  const [query, setQuery] = useState("")
  const [activeId, setActiveId] = useState<GuidelineSpecimen["id"]>(
    GUIDELINE_SPECIMENS[0].id
  )
  const [mode, setMode] = useState<SpecimenMode>("good")
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const filteredItems = useMemo(
    () => GUIDELINE_SPECIMENS.filter((item) => matchesQuery(item, query)),
    [query]
  )

  const activeItem = useMemo(() => {
    if (filteredItems.length === 0) return null
    return (
      filteredItems.find((item) => item.id === activeId) ?? filteredItems[0]
    )
  }, [activeId, filteredItems])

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

  const handleSelectItem = (id: GuidelineSpecimen["id"]) => {
    setActiveId(id)
    setMode("good")
  }

  const handleCopyGuideline = async (item: GuidelineSpecimen) => {
    try {
      await navigator.clipboard.writeText(`${item.title}：${item.summary}`)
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

          <InputGroup className="vocab-search-group w-46 shrink-0 rounded-full transition-[width] focus-within:w-54">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchInputRef}
              type="text"
              aria-label="筛选规范"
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
            <InputGroupAddon align="inline-end">
              {query ? (
                <InputGroupButton
                  size="icon-xs"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery("")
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

        <div className="vocab-workspace">
          <div className="vocab-index-wrap">
            <div className="vocab-index-scroll">
              <div
                className="vocab-index-list"
                role="navigation"
                aria-label="规范词条"
              >
                {filteredItems.map((item) => {
                  const isActive = activeItem?.id === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="vocab-term-btn"
                      aria-current={isActive ? "true" : undefined}
                      onClick={() => handleSelectItem(item.id)}
                    >
                      {item.title}
                    </button>
                  )
                })}
              </div>
            </div>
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
                    onClick={() => setQuery("")}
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

import {
  Activity,
  AppWindow,
  Clipboard,
  FileText,
  MessageSquare,
  RefreshCw,
  X,
} from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import type { PetOverlayPerfSnapshot } from "@/contracts/desktop.generated"
import type {
  AgentStatePayload,
  FrontendPerfPayload,
  OverlaySessionItem,
  OverlaySessionsPayload,
} from "./pet-overlay-bridge"
import type { CopyMode, SessionSource } from "./pet-state"

const TABS = [
  { id: "sessions", label: "最近会话", Icon: MessageSquare },
  { id: "clipboard", label: "剪贴板", Icon: Clipboard },
  { id: "snippets", label: "常用文本", Icon: FileText },
  { id: "perf", label: "性能", Icon: Activity },
] as const
export type OverlayTab = (typeof TABS)[number]["id"]

interface PetPanelProps {
  approvalText: string | null
  onApprovals: () => void
  phase: AgentStatePayload["phase"]
  activeTab: OverlayTab
  onTabChange: (tab: OverlayTab) => void
  efficiency: ReactNode
  sourceFilter: SessionSource
  onSourceChange: (source: SessionSource) => void
  sessions: OverlaySessionsPayload | null
  copyMode: CopyMode
  onCopyModeChange: (mode: CopyMode) => void
  onRefreshSessions: () => void
  onCopySession: (item: OverlaySessionItem, mode: CopyMode) => Promise<boolean>
  onOpenSession: (sessionId: string) => void
  perf: PetOverlayPerfSnapshot | null
  frontendPerf: FrontendPerfPayload | null
  onRefreshPerf: () => void
  onShowMain: () => void
  onCollapse: () => void
}

const ACTIVITY = {
  idle: { label: "待机", color: "#5e8c7a" },
  thinking: { label: "思考", color: "#4176e6" },
  working: { label: "忙碌", color: "#e6933a" },
  attention: { label: "提醒", color: "#e05a4f" },
  error: { label: "告警", color: "#d94848" },
}

const SOURCE_OPTIONS: { id: SessionSource; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "moon", label: "Moon" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "AGY" },
]

function formatBytes(bytes: number): string {
  if (bytes < 0) return "--"
  if (bytes >= 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

function formatSourceBadge(source: string): string {
  const normalized = source.toLowerCase()
  if (normalized === "antigravity") return "AGY"
  if (normalized === "codex") return "Codex"
  if (normalized === "moon") return "Moon"
  return source || "会话"
}

export function PetPanel({
  phase,
  approvalText,
  onApprovals,
  activeTab,
  onTabChange,
  efficiency,
  sourceFilter,
  onSourceChange,
  sessions,
  copyMode,
  onCopyModeChange,
  onRefreshSessions,
  onCopySession,
  onOpenSession,
  perf,
  frontendPerf,
  onRefreshPerf,
  onShowMain,
  onCollapse,
}: PetPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [failedId, setFailedId] = useState<string | null>(null)
  const activity = ACTIVITY[phase]
  const copiedTimer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(copiedTimer.current), [activeTab])

  const handleCopy = async (item: OverlaySessionItem) => {
    setFailedId(null)
    if (!(await onCopySession(item, copyMode))) {
      setFailedId(item.sessionId)
      return
    }
    setCopiedId(item.sessionId)
    window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => {
      setCopiedId((prev) => (prev === item.sessionId ? null : prev))
    }, 1500)
  }

  return (
    <section className="pet-panel" aria-label="Moon 桌面浮窗面板">
      {/* 顶栏：页签 + 快捷操作 */}
      <header
        className="flex items-center justify-between gap-2 px-3 py-2.5"
        style={{ borderBottom: "1px solid var(--pet-border)" }}
      >
        <div className="flex items-center gap-1">
          <span
            className="mr-1 h-2 w-2 rounded-full"
            style={{ backgroundColor: activity.color }}
            title={activity.label}
          />
          {TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeTab === id}
              onClick={() => onTabChange(id)}
              className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors"
              style={{
                backgroundColor:
                  activeTab === id ? "var(--pet-surface-hover)" : "transparent",
                color:
                  activeTab === id
                    ? "var(--pet-foreground)"
                    : "var(--pet-muted)",
              }}
            >
              <Icon
                className="hidden h-3 w-3 min-[432px]:block"
                aria-hidden="true"
              />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onShowMain}
            title="打开 Moon 主窗口"
            aria-label="打开 Moon 主窗口"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:opacity-80"
            style={{ color: "var(--pet-muted)" }}
          >
            <AppWindow className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="收起面板"
            aria-label="收起面板"
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:opacity-80"
            style={{ color: "var(--pet-muted)" }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {approvalText && (
        <button
          type="button"
          className="pet-approval-action"
          onClick={onApprovals}
        >
          {approvalText}
        </button>
      )}
      {activeTab === "sessions" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 筛选栏 */}
          <div className="flex items-center justify-between gap-1.5 px-3 py-2.5">
            <div className="flex items-center gap-1">
              {SOURCE_OPTIONS.map((opt) => {
                const active = sourceFilter === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onSourceChange(opt.id)}
                    className="h-7 cursor-pointer rounded-lg px-2.5 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: active
                        ? "var(--pet-primary)"
                        : "var(--pet-surface-subtle)",
                      color: active ? "#ffffff" : "var(--pet-muted)",
                    }}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              onClick={onRefreshSessions}
              title="刷新最近会话"
              aria-label="刷新最近会话"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors hover:opacity-80"
              style={{
                backgroundColor: "var(--pet-surface-subtle)",
                color: "var(--pet-muted)",
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 会话列表 */}
          <div className="pet-panel-scroll flex-1 space-y-1.5 px-2.5 pb-2.5">
            {!sessions ? (
              <div
                className="flex h-36 items-center justify-center text-xs"
                style={{ color: "var(--pet-muted)" }}
              >
                正在同步最近会话…
              </div>
            ) : !sessions.available ? (
              <div className="flex h-36 flex-col items-center justify-center gap-2 px-4 text-center">
                <p className="text-xs" style={{ color: "var(--pet-muted)" }}>
                  {sessions.reason || "工作台服务未就绪"}
                </p>
                <button
                  type="button"
                  onClick={onRefreshSessions}
                  className="cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium"
                  style={{
                    backgroundColor: "var(--pet-surface-subtle)",
                    color: "var(--pet-foreground)",
                  }}
                >
                  重试
                </button>
              </div>
            ) : !sessions.items || sessions.items.length === 0 ? (
              <div
                className="flex h-36 items-center justify-center text-xs"
                style={{ color: "var(--pet-muted)" }}
              >
                暂无最近会话
              </div>
            ) : (
              sessions.items.map((item) => {
                const isCopied = copiedId === item.sessionId
                return (
                  <div key={item.sessionId} className="pet-session-row">
                    <button
                      type="button"
                      onClick={() => onOpenSession(item.sessionId)}
                      className="min-w-0 flex-1 cursor-pointer text-left"
                      title={`在工作台打开：${item.title}`}
                    >
                      <span className="line-clamp-2 text-xs font-medium break-all">
                        {item.title || "未命名会话"}
                      </span>
                      <span className="mt-1 block truncate text-[11px] text-[var(--pet-muted)]">
                        {[
                          formatSourceBadge(item.source),
                          item.project || item.shortId,
                          item.updatedAt,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopy(item)}
                      className="pet-copy-action"
                      aria-live="polite"
                    >
                      {failedId === item.sessionId
                        ? "重试复制"
                        : isCopied
                          ? "已复制"
                          : copyMode === "prompt"
                            ? "复制交接词"
                            : "复制 ID"}
                    </button>
                  </div>
                )
              })
            )}
          </div>

          {/* 底部复制模式切换 */}
          <footer
            className="flex items-center justify-between px-3 py-1.5 text-[11px]"
            style={{
              borderTop: "1px solid var(--pet-border)",
              color: "var(--pet-muted)",
            }}
          >
            <span>复制内容</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onCopyModeChange("id")}
                className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor:
                    copyMode === "id"
                      ? "var(--pet-surface-hover)"
                      : "transparent",
                  color:
                    copyMode === "id"
                      ? "var(--pet-foreground)"
                      : "var(--pet-muted)",
                }}
              >
                会话 ID
              </button>
              <button
                type="button"
                onClick={() => onCopyModeChange("prompt")}
                className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor:
                    copyMode === "prompt"
                      ? "var(--pet-surface-hover)"
                      : "transparent",
                  color:
                    copyMode === "prompt"
                      ? "var(--pet-foreground)"
                      : "var(--pet-muted)",
                }}
              >
                交接提示词
              </button>
            </div>
          </footer>
        </div>
      ) : activeTab === "perf" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 顶部 3 枚紧凑指标胶囊 */}
          <div className="grid grid-cols-3 gap-1.5 px-3 py-2.5">
            <div
              className="rounded-xl px-2.5 py-2"
              style={{ backgroundColor: "var(--pet-surface-subtle)" }}
            >
              <div
                className="text-[10px]"
                style={{ color: "var(--pet-muted)" }}
              >
                CPU
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">
                {perf ? `${(perf.totalCpuTenths / 10).toFixed(1)}%` : "--"}
              </div>
            </div>
            <div
              className="rounded-xl px-2.5 py-2"
              style={{ backgroundColor: "var(--pet-surface-subtle)" }}
            >
              <div
                className="text-[10px]"
                style={{ color: "var(--pet-muted)" }}
              >
                内存
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">
                {perf ? formatBytes(perf.totalMemoryBytes) : "--"}
              </div>
            </div>
            <div
              className="rounded-xl px-2.5 py-2"
              style={{ backgroundColor: "var(--pet-surface-subtle)" }}
            >
              <div
                className="text-[10px]"
                style={{ color: "var(--pet-muted)" }}
              >
                主窗 FPS
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums">
                {frontendPerf && frontendPerf.fps >= 0
                  ? `${frontendPerf.fps}`
                  : "--"}
              </div>
            </div>
          </div>

          {/* 进程列表 */}
          <div className="pet-panel-scroll flex-1 space-y-1 px-2.5 pb-2">
            {!perf ? (
              <div
                className="flex h-32 items-center justify-center text-xs"
                style={{ color: "var(--pet-muted)" }}
              >
                正在采集进程状态…
              </div>
            ) : perf.processes.length === 0 ? (
              <div
                className="flex h-32 items-center justify-center text-xs"
                style={{ color: "var(--pet-muted)" }}
              >
                暂无进程样本
              </div>
            ) : (
              perf.processes.map((proc) => (
                <div
                  key={proc.pid}
                  className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs"
                  style={{ backgroundColor: "var(--pet-surface-subtle)" }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{proc.name}</div>
                    <div
                      className="text-[10px] tabular-nums"
                      style={{ color: "var(--pet-muted)" }}
                    >
                      PID {proc.pid}
                    </div>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <div className="font-medium">
                      {formatBytes(proc.memoryBytes)}
                    </div>
                    <div
                      className="text-[10px]"
                      style={{ color: "var(--pet-muted)" }}
                    >
                      {(proc.cpuTenths / 10).toFixed(1)}%
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <footer
            className="flex items-center justify-between px-3 py-1.5 text-[11px]"
            style={{
              borderTop: "1px solid var(--pet-border)",
              color: "var(--pet-muted)",
            }}
          >
            <span>
              {perf ? `${perf.processCount} 个进程` : "Moon 实例"}
              {frontendPerf && frontendPerf.heap > 0
                ? ` · JS ${formatBytes(frontendPerf.heap)}`
                : ""}
            </span>
            <button
              type="button"
              onClick={onRefreshPerf}
              className="flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 hover:opacity-80"
              style={{ color: "var(--pet-foreground)" }}
            >
              <RefreshCw className="h-3 w-3" />
              <span>采样</span>
            </button>
          </footer>
        </div>
      ) : (
        efficiency
      )}
    </section>
  )
}

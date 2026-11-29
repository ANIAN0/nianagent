import {
  Activity,
  AppWindow,
  Check,
  Copy,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  X,
} from "lucide-react"
import { useState } from "react"
import type { PetOverlayPerfSnapshot } from "@/contracts/desktop.generated"
import type {
  FrontendPerfPayload,
  OverlaySessionItem,
  OverlaySessionsPayload,
} from "./pet-overlay-bridge"
import {
  PET_MOODS,
  type CopyMode,
  type PetMood,
  type SessionSource,
} from "./pet-state"

export type OverlayTab = "sessions" | "perf"

interface PetPanelProps {
  mood: PetMood
  activeTab: OverlayTab
  onTabChange: (tab: OverlayTab) => void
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
  mood,
  activeTab,
  onTabChange,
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
  const meta = PET_MOODS[mood]

  const handleCopy = async (item: OverlaySessionItem) => {
    if (!(await onCopySession(item, copyMode))) return
    setCopiedId(item.sessionId)
    window.setTimeout(() => {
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
            style={{ backgroundColor: meta.ringColor }}
            title={`志摩凛 · ${meta.label}`}
          />
          <button
            type="button"
            onClick={() => onTabChange("sessions")}
            className="flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor:
                activeTab === "sessions"
                  ? "var(--pet-surface-hover)"
                  : "transparent",
              color:
                activeTab === "sessions"
                  ? "var(--pet-foreground)"
                  : "var(--pet-muted)",
            }}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>最近会话</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange("perf")}
            className="flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor:
                activeTab === "perf"
                  ? "var(--pet-surface-hover)"
                  : "transparent",
              color:
                activeTab === "perf"
                  ? "var(--pet-foreground)"
                  : "var(--pet-muted)",
            }}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>实例状态</span>
          </button>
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

      {activeTab === "sessions" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 筛选栏 */}
          <div className="flex items-center justify-between gap-1.5 px-3 py-2">
            <div className="flex items-center gap-1">
              {SOURCE_OPTIONS.map((opt) => {
                const active = sourceFilter === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onSourceChange(opt.id)}
                    className="cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors"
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
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors"
              style={{
                backgroundColor: "var(--pet-surface-subtle)",
                color: "var(--pet-muted)",
              }}
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>

          {/* 会话列表 */}
          <div className="pet-panel-scroll flex-1 space-y-1 px-2.5 pb-2">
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
                  <div
                    key={item.sessionId}
                    className="group flex items-center gap-2 rounded-xl px-2.5 py-2 transition-colors"
                    style={{ backgroundColor: "var(--pet-surface-subtle)" }}
                  >
                    <button
                      type="button"
                      onClick={() => handleCopy(item)}
                      className="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
                      title={`点击复制${copyMode === "prompt" ? "交接提示词" : "会话 ID"}`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: "var(--pet-surface-strong)",
                            color: "var(--pet-primary)",
                          }}
                        >
                          {formatSourceBadge(item.source)}
                        </span>
                        <span className="truncate text-xs font-medium">
                          {item.title || "未命名会话"}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 flex items-center gap-1.5 truncate text-[10.5px]"
                        style={{ color: "var(--pet-muted)" }}
                      >
                        <span className="truncate">
                          {item.project || item.shortId}
                        </span>
                        {item.updatedAt && (
                          <>
                            <span>·</span>
                            <span className="shrink-0">{item.updatedAt}</span>
                          </>
                        )}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => handleCopy(item)}
                        aria-label="复制会话"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors"
                        style={{
                          color: isCopied ? "#3aa675" : "var(--pet-muted)",
                        }}
                      >
                        {isCopied ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenSession(item.sessionId)}
                        title="在工作台打开"
                        aria-label="在工作台打开"
                        className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-colors"
                        style={{ color: "var(--pet-muted)" }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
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
            <span>左键复制</span>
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
      ) : (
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
      )}
    </section>
  )
}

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
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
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
  idle: { label: "待机", dotClass: "bg-status-success" },
  thinking: { label: "思考", dotClass: "bg-primary" },
  working: { label: "忙碌", dotClass: "bg-status-warning" },
  attention: { label: "提醒", dotClass: "bg-destructive" },
  error: { label: "告警", dotClass: "bg-destructive" },
} as const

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
      <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn("size-2 shrink-0 rounded-full", activity.dotClass)}
            title={activity.label}
          />
          <Tabs
            value={activeTab}
            onValueChange={(value) => onTabChange(value as OverlayTab)}
            className="min-w-0"
          >
            <TabsList className="h-7 bg-muted/60">
              {TABS.map(({ id, label, Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className="h-6 gap-1 px-2 text-xs"
                >
                  <Icon
                    className="hidden size-3 min-[432px]:block"
                    aria-hidden="true"
                  />
                  <span>{label}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onShowMain}
            title="打开 Moon 主窗口"
            aria-label="打开 Moon 主窗口"
            className="text-muted-foreground"
          >
            <AppWindow className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onCollapse}
            title="收起面板"
            aria-label="收起面板"
            className="text-muted-foreground"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </header>

      {approvalText && (
        <div className="px-3 pt-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-full justify-start text-xs"
            onClick={onApprovals}
          >
            {approvalText}
          </Button>
        </div>
      )}
      {activeTab === "sessions" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 筛选栏 */}
          <div className="flex items-center justify-between gap-1.5 px-3 py-2.5">
            <Tabs
              value={sourceFilter}
              onValueChange={(value) => onSourceChange(value as SessionSource)}
            >
              <TabsList className="h-7">
                {SOURCE_OPTIONS.map((opt) => (
                  <TabsTrigger
                    key={opt.id}
                    value={opt.id}
                    className="h-6 px-2.5 text-xs"
                  >
                    {opt.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              onClick={onRefreshSessions}
              title="刷新最近会话"
              aria-label="刷新最近会话"
            >
              <RefreshCw className="size-3.5" />
            </Button>
          </div>

          {/* 会话列表 */}
          <div className="pet-panel-scroll flex flex-1 flex-col gap-1.5 px-3 pb-2.5">
            {!sessions ? (
              <div
                className="flex flex-col gap-1.5 py-1"
                role="status"
                aria-label="正在同步最近会话"
              >
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : !sessions.available ? (
              <Alert variant="destructive" className="my-2">
                <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                  <span>{sessions.reason || "工作台服务未就绪"}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={onRefreshSessions}
                  >
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            ) : !sessions.items || sessions.items.length === 0 ? (
              <Empty className="min-h-36 py-6">
                <EmptyHeader>
                  <EmptyDescription className="text-xs">
                    暂无最近会话
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              sessions.items.map((item) => {
                const isCopied = copiedId === item.sessionId
                return (
                  <div key={item.sessionId} className="pet-session-row">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => onOpenSession(item.sessionId)}
                      className="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-0.5 px-1 py-0.5 text-left whitespace-normal hover:bg-transparent"
                      title={`在工作台打开：${item.title}`}
                    >
                      <span className="line-clamp-2 text-xs font-medium break-all text-foreground">
                        {item.title || "未命名会话"}
                      </span>
                      <span className="block w-full truncate text-[11px] font-normal text-muted-foreground">
                        {[
                          formatSourceBadge(item.source),
                          item.project || item.shortId,
                          item.updatedAt,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => handleCopy(item)}
                      aria-live="polite"
                    >
                      {failedId === item.sessionId
                        ? "重试复制"
                        : isCopied
                          ? "已复制"
                          : copyMode === "prompt"
                            ? "复制交接词"
                            : "复制 ID"}
                    </Button>
                  </div>
                )
              })
            )}
          </div>

          {/* 底部复制模式切换 */}
          <footer className="flex items-center justify-between border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>复制内容</span>
            <Tabs
              value={copyMode}
              onValueChange={(value) => onCopyModeChange(value as CopyMode)}
            >
              <TabsList className="h-6">
                <TabsTrigger value="id" className="h-5 px-2 text-[11px]">
                  会话 ID
                </TabsTrigger>
                <TabsTrigger value="prompt" className="h-5 px-2 text-[11px]">
                  交接提示词
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </footer>
        </div>
      ) : activeTab === "perf" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 顶部 3 枚紧凑指标胶囊 */}
          <div className="grid grid-cols-3 gap-1.5 px-3 py-2.5">
            <Card size="sm" className="gap-0.5 rounded-lg py-2">
              <CardContent className="px-2.5">
                <div className="text-[10px] text-muted-foreground">CPU</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums">
                  {perf ? `${(perf.totalCpuTenths / 10).toFixed(1)}%` : "--"}
                </div>
              </CardContent>
            </Card>
            <Card size="sm" className="gap-0.5 rounded-lg py-2">
              <CardContent className="px-2.5">
                <div className="text-[10px] text-muted-foreground">内存</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums">
                  {perf ? formatBytes(perf.totalMemoryBytes) : "--"}
                </div>
              </CardContent>
            </Card>
            <Card size="sm" className="gap-0.5 rounded-lg py-2">
              <CardContent className="px-2.5">
                <div className="text-[10px] text-muted-foreground">
                  主窗 FPS
                </div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums">
                  {frontendPerf && frontendPerf.fps >= 0
                    ? `${frontendPerf.fps}`
                    : "--"}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* 进程列表 */}
          <div className="pet-panel-scroll flex flex-1 flex-col gap-1 px-3 pb-2">
            {!perf ? (
              <div
                className="flex h-32 items-center justify-center gap-2 text-xs text-muted-foreground"
                role="status"
              >
                <Spinner className="size-3.5" />
                <span>正在采集进程状态…</span>
              </div>
            ) : perf.processes.length === 0 ? (
              <Empty className="min-h-32 py-6">
                <EmptyHeader>
                  <EmptyDescription className="text-xs">
                    暂无进程样本
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              perf.processes.map((proc) => (
                <div
                  key={proc.pid}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/50 px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{proc.name}</div>
                    <div className="text-[10px] text-muted-foreground tabular-nums">
                      PID {proc.pid}
                    </div>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <div className="font-medium">
                      {formatBytes(proc.memoryBytes)}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {(proc.cpuTenths / 10).toFixed(1)}%
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <footer className="flex items-center justify-between border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>
              {perf ? `${perf.processCount} 个进程` : "Moon 实例"}
              {frontendPerf && frontendPerf.heap > 0
                ? ` · JS ${formatBytes(frontendPerf.heap)}`
                : ""}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onRefreshPerf}
            >
              <RefreshCw data-icon="inline-start" />
              <span>采样</span>
            </Button>
          </footer>
        </div>
      ) : (
        efficiency
      )}
    </section>
  )
}

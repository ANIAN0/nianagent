import { useCallback, useEffect, useState } from "react"
import { ArrowLeft, CalendarClock, Pause, Play, Plus } from "lucide-react"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { OperationFeedback } from "@/components/feedback/operation-feedback"
import type { ScheduleRun, ScheduleTask } from "@/contracts/rpc.generated"
import {
  useMaintenanceBlocker,
  useMaintenanceFrozen,
} from "@/lib/maintenance/maintenance-coordinator"
import { rpcCall } from "@/lib/rpc/client"
import { cn } from "@/lib/utils"
import { ScheduleEditor, type ScheduleCatalogs } from "./schedule-editor"
import {
  describeTiming,
  formatScheduleTime,
  runStatusNames,
  taskStateNames,
} from "./schedule-display"

import {
  retryWindow,
  unknownIssue,
  useScheduleRead,
  useScheduleWrite,
  type Write,
} from "./schedule-client"

function PendingRows({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-3 py-4" role="status" aria-label={label}>
      {[1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-12 w-full" />
      ))}
    </div>
  )
}

function Paging({
  previous,
  next,
  onPrevious,
  onNext,
}: {
  previous: boolean
  next: string | null
  onPrevious: () => void
  onNext: (cursor: string) => void
}) {
  if (!previous && !next) return null
  return (
    <div className="flex justify-end gap-2 pt-3">
      <Button
        size="sm"
        variant="ghost"
        disabled={!previous}
        onClick={onPrevious}
      >
        上一页
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={!next}
        onClick={() => next && onNext(next)}
      >
        下一页
      </Button>
    </div>
  )
}

function RunHistoryRow({
  run,
  onOpenConversation,
}: {
  run: ScheduleRun
  onOpenConversation: (id: string) => void
}) {
  const trigger = { manual: "手动", scheduled: "定时", catchup: "补跑" }[
    run.trigger
  ]
  return (
    <li className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b py-3 last:border-b-0">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium tabular-nums">
            {formatScheduleTime(run.startedAt)}
          </span>
          <span className="text-xs text-muted-foreground">{trigger}</span>
          <Badge
            variant={run.status === "failed" ? "destructive" : "secondary"}
          >
            {runStatusNames[run.status]}
          </Badge>
        </div>
        {run.scheduledAt && run.trigger === "catchup" && (
          <span className="text-xs text-muted-foreground">
            原排期 · {formatScheduleTime(run.scheduledAt)}
          </span>
        )}
        {run.issue && (
          <p className="text-sm break-words text-muted-foreground">
            {run.issue.summary}
          </p>
        )}
      </div>
      {run.sessionAvailable && run.sessionId && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onOpenConversation(run.sessionId!)}
        >
          打开会话
        </Button>
      )}
    </li>
  )
}

function TaskDetail({
  id,
  catalogs,
  revision,
  blocked,
  hostUnavailable,
  onEdit,
  onRemove,
  onWrite,
  onBack,
  onRefresh,
  onOpenConversation,
}: {
  id: string
  catalogs: ScheduleCatalogs
  revision: number
  blocked: boolean
  hostUnavailable: boolean
  onEdit: (task: ScheduleTask) => void
  onRemove: (task: ScheduleTask) => void
  onWrite: (write: Write) => void
  onBack: () => void
  onRefresh: () => void
  onOpenConversation: (id: string) => void
}) {
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const read = useCallback(
    (signal: AbortSignal) => rpcCall("scheduleRead", { id }, signal),
    [id]
  )
  const readRuns = useCallback(
    (signal: AbortSignal) =>
      rpcCall("scheduleRuns", { id, cursor, limit: 25 }, signal),
    [id, cursor]
  )
  const detail = useScheduleRead(read, revision)
  const history = useScheduleRead(readRuns, revision)
  const task = detail?.value
  const work = catalogs.workspaces.items.find(
    (item) => item.id === task?.workspaceId
  )
  const connection = catalogs.models.connections.find(
    (item) => item.id === task?.connectionId
  )
  const model = connection?.models.find((item) => item.id === task?.modelId)
  const active =
    task?.lastRunStatus &&
    ["preparing", "running", "waiting"].includes(task.lastRunStatus)
  const writeIdentity = () => ({
    id,
    expectedRevision: task!.revision,
    requestId: crypto.randomUUID(),
  })

  return (
    <article
      className="flex min-w-0 flex-col gap-5 p-4 md:p-6"
      aria-label="任务详情"
    >
      <Button
        variant="ghost"
        size="sm"
        className="self-start md:hidden"
        onClick={onBack}
      >
        <ArrowLeft data-icon="inline-start" />
        任务列表
      </Button>
      {!detail && <PendingRows label="正在读取任务" />}
      {detail?.issue && (
        <OperationFeedback
          title="任务详情"
          {...detail.issue}
          notify={false}
          actions={
            <Button size="sm" variant="outline" onClick={onRefresh}>
              重新读取
            </Button>
          }
        />
      )}
      {task && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-2">
              <h2 className="text-xl font-semibold [overflow-wrap:anywhere] break-words">
                {task.name}
              </h2>
              <Badge variant="outline" className="self-start">
                {taskStateNames[task.state]}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={blocked || !!active || hostUnavailable}
                onClick={() =>
                  onWrite({
                    operation: "scheduleRunNow",
                    input: writeIdentity(),
                  })
                }
              >
                <Play data-icon="inline-start" />
                立即运行
              </Button>
              {task.state !== "ended" && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={blocked}
                  onClick={() =>
                    onWrite({
                      operation: "scheduleSetPaused",
                      input: {
                        ...writeIdentity(),
                        paused: task.state === "active",
                      },
                    })
                  }
                >
                  {task.state === "active" ? (
                    <Pause data-icon="inline-start" />
                  ) : (
                    <Play data-icon="inline-start" />
                  )}
                  {task.state === "active" ? "暂停" : "恢复"}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={blocked}
                onClick={() => onEdit(task)}
              >
                编辑
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={blocked || !!active}
                onClick={() => onRemove(task)}
              >
                删除
              </Button>
            </div>
          </header>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-muted-foreground">排期</dt>
            <dd className="break-words">{describeTiming(task.timing)}</dd>
            <dt className="text-muted-foreground">下次运行</dt>
            <dd>
              {formatScheduleTime(
                task.nextRunAt,
                "timeZone" in task.timing ? task.timing.timeZone : undefined
              )}
            </dd>
            <dt className="text-muted-foreground">工作区</dt>
            <dd className="break-words">{work?.name ?? "原工作区不可用"}</dd>
            <dt className="text-muted-foreground">模型</dt>
            <dd className="break-words">{model?.name ?? task.modelId}</dd>
            <dt className="text-muted-foreground">会话权限</dt>
            <dd>{task.permissionMode === "read-only" ? "只读" : "工作区"}</dd>
          </dl>
          <p
            className="max-h-52 overflow-auto rounded-lg border bg-muted/25 p-3 text-sm wrap-anywhere whitespace-pre-wrap"
            aria-label="执行指令"
          >
            {task.prompt}
          </p>
          <section className="flex min-w-0 flex-col" aria-label="运行记录">
            <h3 className="text-base font-medium">运行记录</h3>
            {!history && <PendingRows label="正在读取运行记录" />}
            {history?.issue && (
              <OperationFeedback
                title="运行记录"
                {...history.issue}
                notify={false}
                actions={
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCursors([])
                      onRefresh()
                    }}
                  >
                    重新读取
                  </Button>
                }
              />
            )}
            {history?.value?.items.length === 0 && (
              <Empty className="mt-3 border py-6">
                <EmptyHeader>
                  <EmptyTitle className="text-sm font-normal">
                    暂无运行记录
                  </EmptyTitle>
                </EmptyHeader>
              </Empty>
            )}
            {history?.value && (
              <>
                <ul>
                  {history.value.items.map((run) => (
                    <RunHistoryRow
                      key={run.id}
                      run={run}
                      onOpenConversation={onOpenConversation}
                    />
                  ))}
                </ul>
                <Paging
                  previous={cursors.length > 0}
                  next={history.value.nextCursor}
                  onPrevious={() => setCursors((items) => items.slice(0, -1))}
                  onNext={(next) => setCursors((items) => [...items, next])}
                />
              </>
            )}
          </section>
        </>
      )}
    </article>
  )
}

export function SchedulePage({
  workspaces,
  models,
  onOpenConversation,
}: ScheduleCatalogs & { onOpenConversation: (id: string) => void }) {
  const [selected, setSelected] = useState<string>()
  const [editor, setEditor] = useState<"new" | ScheduleTask>()
  const [remove, setRemove] = useState<ScheduleTask>()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<"all" | ScheduleTask["state"]>("all")
  const [cursors, setCursors] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const cursor = cursors.at(-1)
  const frozen = useMaintenanceFrozen()
  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  const read = useCallback(
    (signal: AbortSignal) =>
      rpcCall(
        "scheduleList",
        {
          query,
          state: filter === "all" ? undefined : filter,
          cursor,
          limit: 30,
        },
        signal
      ),
    [cursor, filter, query]
  )
  const listing = useScheduleRead(read, revision)
  const write = useScheduleWrite((item, result) => {
    if (
      item.operation === "scheduleCreate" ||
      item.operation === "scheduleUpdate"
    ) {
      if ("name" in result) setSelected(result.id)
      if (item.operation === "scheduleCreate") {
        setFilter("all")
        setQuery("")
        setCursors([])
      }
      setEditor(undefined)
    } else if (item.operation === "scheduleRemove") {
      setSelected((id) => (id === item.input.id ? undefined : id))
      setCursors([])
      setRemove(undefined)
    }
  }, refresh)
  useMaintenanceBlocker("schedule-write", "正在保存定时任务", write.pending)
  const blocked = write.pending || !!write.attempt || frozen
  const runtimeIssue = listing?.value?.runtimeIssue
  const visibleIssue =
    write.issue ?? (write.attempt && !write.pending ? unknownIssue : undefined)
  const timestamp = write.attempt?.timestamp
  const [expiredTimestamp, setExpiredTimestamp] = useState<number>()
  useEffect(() => {
    if (timestamp === undefined) return
    let timer: number
    const checkExpiry = () => {
      const age = Date.now() - timestamp
      if (age < 0 || age >= retryWindow) setExpiredTimestamp(timestamp)
      else
        timer = window.setTimeout(
          checkExpiry,
          Math.min(retryWindow - age, 2_147_483_647)
        )
    }
    timer = window.setTimeout(checkExpiry, 0)
    return () => window.clearTimeout(timer)
  }, [timestamp])
  const expired = timestamp !== undefined && timestamp === expiredTimestamp
  const recovery = write.attempt && (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void write.check()}
        disabled={write.pending}
      >
        {write.pending && <Spinner data-icon="inline-start" />}核对原请求
      </Button>
      {expired ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={write.forgetExpired}
          disabled={write.pending}
        >
          关闭已过期请求
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={write.retryOriginal}
          disabled={write.pending || frozen}
        >
          用原请求重试
        </Button>
      )}
    </>
  )

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background pt-12 md:pt-0"
      aria-label="定时任务"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-4 md:px-6">
        <h1 className="text-xl font-semibold">定时任务</h1>
        <Button
          disabled={blocked}
          onClick={() => {
            write.clearIssue()
            setEditor("new")
          }}
        >
          <Plus data-icon="inline-start" />
          新建任务
        </Button>
      </header>
      {(runtimeIssue || (visibleIssue && !editor && !remove)) && (
        <div className="shrink-0 border-b px-4 py-2 md:px-6">
          {runtimeIssue && (
            <OperationFeedback
              title="定时任务宿主"
              message={runtimeIssue.summary}
              severity={runtimeIssue.severity}
              notify={false}
            />
          )}
          {visibleIssue && !editor && !remove && (
            <OperationFeedback
              title="任务操作"
              {...visibleIssue}
              notify={false}
              actions={recovery}
            />
          )}
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(13rem,18rem)_minmax(0,1fr)]">
        <aside
          className={cn(
            "flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto p-4 md:border-r",
            selected && "max-md:hidden"
          )}
          aria-label="任务列表"
        >
          <Input
            value={query}
            maxLength={120}
            placeholder="搜索任务"
            aria-label="搜索任务"
            onChange={(event) => {
              setQuery(event.target.value)
              setCursors([])
            }}
          />
          <Select
            value={filter}
            onValueChange={(value) => {
              setFilter(value)
              setCursors([])
            }}
          >
            <SelectTrigger className="w-full" aria-label="按任务状态筛选">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="active">已启用</SelectItem>
                <SelectItem value="paused">已暂停</SelectItem>
                <SelectItem value="ended">已结束</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          {!listing && <PendingRows label="正在读取任务列表" />}
          {listing?.issue && (
            <OperationFeedback
              title="任务列表"
              {...listing.issue}
              notify={false}
              actions={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setCursors([])
                    refresh()
                  }}
                >
                  重新读取
                </Button>
              }
            />
          )}
          {listing?.value?.items.length === 0 && (
            <Empty className="px-2 py-7">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarClock />
                </EmptyMedia>
                <EmptyTitle>
                  {query || filter !== "all"
                    ? "没有符合条件的任务"
                    : "暂无定时任务"}
                </EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                {query || filter !== "all" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setQuery("")
                      setFilter("all")
                      setCursors([])
                    }}
                  >
                    清除筛选
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={blocked}
                    onClick={() => {
                      write.clearIssue()
                      setEditor("new")
                    }}
                  >
                    新建任务
                  </Button>
                )}
              </EmptyContent>
            </Empty>
          )}
          {listing?.value && (
            <>
              <ul className="flex flex-col gap-1">
                {listing.value.items.map((task) => (
                  <li key={task.id}>
                    <Button
                      variant="ghost"
                      aria-pressed={selected === task.id}
                      title={task.name}
                      className={cn(
                        "h-auto w-full items-start justify-start gap-2 px-2 py-2 text-left",
                        selected === task.id &&
                          "bg-accent text-accent-foreground"
                      )}
                      onClick={() => {
                        write.clearIssue()
                        setSelected(task.id)
                      }}
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="truncate">{task.name}</span>
                        <span className="truncate text-xs font-normal text-muted-foreground">
                          {task.nextRunAt
                            ? formatScheduleTime(task.nextRunAt)
                            : taskStateNames[task.state]}
                        </span>
                      </span>
                      {task.lastRunStatus &&
                        ["failed", "waiting", "unknown"].includes(
                          task.lastRunStatus
                        ) && (
                          <Badge variant="outline">
                            {runStatusNames[task.lastRunStatus]}
                          </Badge>
                        )}
                    </Button>
                  </li>
                ))}
              </ul>
              <Paging
                previous={cursors.length > 0}
                next={listing.value.nextCursor}
                onPrevious={() => setCursors((items) => items.slice(0, -1))}
                onNext={(next) => setCursors((items) => [...items, next])}
              />
            </>
          )}
        </aside>
        {selected ? (
          <div className="min-h-0 min-w-0 overflow-y-auto">
            <TaskDetail
              key={selected}
              id={selected}
              catalogs={{ workspaces, models }}
              revision={revision}
              blocked={blocked}
              hostUnavailable={!!runtimeIssue}
              onEdit={(task) => {
                write.clearIssue()
                setEditor(task)
              }}
              onRemove={(task) => {
                write.clearIssue()
                setRemove(task)
              }}
              onWrite={write.submit}
              onBack={() => setSelected(undefined)}
              onRefresh={refresh}
              onOpenConversation={onOpenConversation}
            />
          </div>
        ) : (
          <div className="hidden items-center justify-center md:flex">
            {listing?.value && listing.value.items.length > 0 && (
              <p className="text-sm text-muted-foreground">选择任务查看详情</p>
            )}
          </div>
        )}
      </div>
      {editor && (
        <ScheduleEditor
          task={editor === "new" ? undefined : editor}
          catalogs={{ workspaces, models }}
          pending={write.pending}
          blocked={blocked}
          issue={visibleIssue}
          recovery={recovery}
          onClose={() => setEditor(undefined)}
          onSave={(definition, state) => {
            const requestId = crypto.randomUUID()
            write.submit(
              editor === "new"
                ? {
                    operation: "scheduleCreate",
                    input: { requestId, definition, state },
                  }
                : {
                    operation: "scheduleUpdate",
                    input: {
                      id: editor.id,
                      expectedRevision: editor.revision,
                      requestId,
                      patch: definition,
                    },
                  }
            )
          }}
        />
      )}
      <AlertDialog
        open={!!remove}
        onOpenChange={(open) => {
          if (!open && !write.pending) setRemove(undefined)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除定时任务？</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">
              「{remove?.name}
              」的排期和运行记录将删除。生成的会话会保留在会话历史中。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {visibleIssue && (
            <OperationFeedback
              title="删除任务"
              {...visibleIssue}
              notify={false}
              actions={recovery}
            />
          )}
          <AlertDialogFooter>
            <Button
              variant="outline"
              onClick={() => setRemove(undefined)}
              disabled={write.pending}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={blocked}
              onClick={() =>
                remove &&
                write.submit({
                  operation: "scheduleRemove",
                  input: {
                    id: remove.id,
                    expectedRevision: remove.revision,
                    requestId: crypto.randomUUID(),
                  },
                })
              }
            >
              {write.pending && <Spinner data-icon="inline-start" />}删除任务
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

import { useEffect, useState, type ReactNode } from "react"
import { ModelPicker } from "@/components/composer/model-picker"
import { WorkspacePicker } from "@/components/composer/workspace-picker"
import type { Workspace, ComposerData } from "@/lib/composer/types"
import type { ModelConnection } from "@/contracts/rpc.generated"
import { modelSelectionId } from "@/lib/composer/model-selection"
import { thinkingLabels } from "@/lib/composer/model-thinking"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { OperationFeedback } from "@/components/feedback/operation-feedback"
import {
  feedbackFromError,
  type FeedbackDescription,
} from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import type {
  RpcResults,
  ScheduleDefinition,
  ScheduleTask,
  ScheduleTiming,
} from "@/contracts/rpc.generated"
import { formatScheduleTime, timingNames, weekDays } from "./schedule-display"

export type ScheduleCatalogs = {
  workspaces: {
    items: Workspace[]
    selectedId?: string
    loading: boolean
    error: string
    issue?: FeedbackDescription
    refresh: (signal?: AbortSignal) => void | Promise<void>
    choose: (signal?: AbortSignal) => Promise<Workspace | null | undefined>
  }
  models: {
    connections: ModelConnection[]
    data: Pick<
      ComposerData,
      "models" | "modelLabels" | "modelThinking" | "modelCatalog"
    >
  }
}

function initialTiming(
  kind: ScheduleTiming["kind"],
  prior?: ScheduleTiming
): ScheduleTiming {
  const time = prior && "time" in prior ? prior.time : "09:00"
  const timeZone =
    prior && "timeZone" in prior
      ? prior.timeZone
      : Intl.DateTimeFormat().resolvedOptions().timeZone
  switch (kind) {
    case "at":
      return { kind, date: "", time, timeZone }
    case "every":
      return { kind, minutes: 60 }
    case "daily":
      return { kind, time, timeZone }
    case "weekly":
      return { kind, time, timeZone, weekdays: [1, 2, 3, 4, 5] }
    case "cron":
      return { kind, expression: "0 9 * * 1-5", timeZone }
  }
}

type Preview = {
  key: string
  result?: RpcResults["schedulePreview"]
  issue?: FeedbackDescription
}

function TimingFields({
  timing,
  setTiming,
  disabled,
}: {
  timing: ScheduleTiming
  setTiming: (timing: ScheduleTiming) => void
  disabled: boolean
}) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="schedule-frequency">频率</FieldLabel>
        <Select
          value={timing.kind}
          disabled={disabled}
          onValueChange={(kind) => setTiming(initialTiming(kind, timing))}
        >
          <SelectTrigger id="schedule-frequency" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {Object.entries(timingNames).map(([kind, name]) => (
                <SelectItem key={kind} value={kind}>
                  {name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {timing.kind === "at" && (
        <Field>
          <FieldLabel htmlFor="schedule-date">日期</FieldLabel>
          <Input
            id="schedule-date"
            type="date"
            required
            value={timing.date}
            disabled={disabled}
            onChange={(event) =>
              setTiming({ ...timing, date: event.target.value })
            }
          />
        </Field>
      )}
      {"time" in timing && (
        <Field>
          <FieldLabel htmlFor="schedule-time">时间</FieldLabel>
          <Input
            id="schedule-time"
            type="time"
            required
            value={timing.time}
            disabled={disabled}
            onChange={(event) =>
              setTiming({ ...timing, time: event.target.value })
            }
          />
        </Field>
      )}
      {timing.kind === "every" && (
        <Field>
          <FieldLabel htmlFor="schedule-minutes">间隔（分钟）</FieldLabel>
          <Input
            id="schedule-minutes"
            type="number"
            min={1}
            step={1}
            required
            value={timing.minutes || ""}
            disabled={disabled}
            onChange={(event) =>
              setTiming({ ...timing, minutes: Number(event.target.value) })
            }
          />
        </Field>
      )}
      {timing.kind === "weekly" && (
        <FieldSet>
          <FieldLegend>运行日</FieldLegend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {weekDays.map((label, index) => {
              const day = index + 1
              return (
                <Field orientation="horizontal" className="w-auto" key={day}>
                  <Checkbox
                    id={`schedule-weekday-${day}`}
                    checked={timing.weekdays.includes(day)}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      setTiming({
                        ...timing,
                        weekdays: (checked
                          ? [...timing.weekdays, day]
                          : timing.weekdays.filter((item) => item !== day)
                        ).sort((a, b) => a - b),
                      })
                    }
                  />
                  <FieldLabel htmlFor={`schedule-weekday-${day}`}>
                    {label}
                  </FieldLabel>
                </Field>
              )
            })}
          </div>
        </FieldSet>
      )}
      {timing.kind === "cron" && (
        <Field>
          <FieldLabel htmlFor="schedule-cron">Cron 表达式</FieldLabel>
          <Input
            id="schedule-cron"
            required
            maxLength={160}
            placeholder="0 9 * * 1-5"
            value={timing.expression}
            disabled={disabled}
            onChange={(event) =>
              setTiming({ ...timing, expression: event.target.value })
            }
          />
        </Field>
      )}
      {"timeZone" in timing && (
        <Field>
          <FieldLabel htmlFor="schedule-timezone">时区</FieldLabel>
          <Input
            id="schedule-timezone"
            required
            maxLength={100}
            placeholder="Asia/Shanghai"
            value={timing.timeZone}
            disabled={disabled}
            onChange={(event) =>
              setTiming({ ...timing, timeZone: event.target.value })
            }
          />
        </Field>
      )}
    </>
  )
}

export function ScheduleEditor({
  task,
  catalogs,
  pending,
  blocked,
  issue,
  recovery,
  onClose,
  onSave,
}: {
  task?: ScheduleTask
  catalogs: ScheduleCatalogs
  pending: boolean
  blocked: boolean
  issue?: FeedbackDescription
  recovery?: ReactNode
  onClose: () => void
  onSave: (definition: ScheduleDefinition, state: "active" | "paused") => void
}) {
  const { workspaces, models } = catalogs
  const [name, setName] = useState(task?.name ?? "")
  const [prompt, setPrompt] = useState(task?.prompt ?? "")
  const [workspaceId, setWorkspaceId] = useState(
    task?.workspaceId ?? workspaces.selectedId ?? ""
  )
  const [selection, setSelection] = useState(() => {
    if (!task) return models.data.models[0] ?? ""
    const connection = models.connections.find(
      (item) => item.id === task.connectionId
    )
    const model = connection?.models.find((item) => item.id === task.modelId)
    return connection && model ? modelSelectionId(connection, model) : ""
  })
  const [thinking, setThinking] = useState<ScheduleDefinition["thinking"]>(
    task?.thinking ?? "off"
  )
  const [permissionMode, setPermissionMode] = useState<
    ScheduleDefinition["permissionMode"]
  >(task?.permissionMode ?? "read-only")
  const [timing, setTiming] = useState<ScheduleTiming>(
    task?.timing ?? initialTiming("daily")
  )
  const [enabled, setEnabled] = useState(true)
  const [preview, setPreview] = useState<Preview>()
  const [previewRevision, setPreviewRevision] = useState(0)
  const timingKey = JSON.stringify(timing)
  const timingChanged = !task || timingKey !== JSON.stringify(task.timing)
  const feasibleInput = timing.kind !== "at" || !!timing.date
  const chosen = models.connections
    .flatMap((connection) =>
      connection.models.map((model) => ({ connection, model }))
    )
    .find(
      ({ connection, model }) =>
        modelSelectionId(connection, model) === selection
    )
  const hasModel = !!chosen && models.data.models.includes(selection)
  const levels = chosen?.model.supportedThinkingLevels?.length
    ? chosen.model.supportedThinkingLevels
    : (["off"] as const)
  const effectiveThinking = levels.some((level) => level === thinking)
    ? thinking
    : levels[0]
  const workspace = workspaces.items.find((item) => item.id === workspaceId)
  const workspaceInvalid = Boolean(task && !workspace && !workspaces.loading)
  const modelInvalid = Boolean(
    task && !hasModel && models.data.modelCatalog?.status === "ready"
  )
  const disabled = pending || blocked

  useEffect(() => {
    if (!timingChanged || !feasibleInput) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void rpcCall("schedulePreview", { timing }, controller.signal).then(
        (result) => {
          if (!controller.signal.aborted) setPreview({ key: timingKey, result })
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setPreview({
              key: timingKey,
              issue: feedbackFromError(error, "无法计算下次运行时间。"),
            })
        }
      )
    }, 260)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [feasibleInput, timing, timingChanged, timingKey, previewRevision])

  const currentPreview = preview?.key === timingKey ? preview : undefined
  const canSave =
    !!name.trim() &&
    !!prompt.trim() &&
    !!workspace &&
    workspace.available !== false &&
    hasModel &&
    (!timingChanged || !!currentPreview?.result)
  const next = timingChanged
    ? currentPreview?.result?.nextRunAt
    : task?.nextRunAt
  const zone =
    "timeZone" in timing
      ? (currentPreview?.result?.timeZone ??
        (!timingChanged ? timing.timeZone : undefined))
      : undefined

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <SheetContent
        className="data-[side=right]:w-full sm:data-[side=right]:max-w-lg"
        showCloseButton={!pending}
      >
        <SheetHeader>
          <SheetTitle>{task ? "编辑任务" : "新建任务"}</SheetTitle>
          <SheetDescription className="sr-only">
            设置指令、工作区和排期。
          </SheetDescription>
        </SheetHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault()
            if (disabled || !canSave || !chosen) return
            onSave(
              {
                name,
                prompt,
                workspaceId,
                connectionId: chosen.connection.id,
                modelId: chosen.model.id,
                thinking: effectiveThinking,
                permissionMode,
                timing,
              },
              enabled ? "active" : "paused"
            )
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="schedule-name">任务名称</FieldLabel>
                <Input
                  id="schedule-name"
                  required
                  maxLength={120}
                  disabled={disabled}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="schedule-prompt">执行指令</FieldLabel>
                <Textarea
                  id="schedule-prompt"
                  required
                  rows={5}
                  maxLength={100000}
                  disabled={disabled}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </Field>
              <Field data-invalid={workspaceInvalid || undefined}>
                <FieldTitle>工作区</FieldTitle>
                <WorkspacePicker
                  workspaces={workspaces.items}
                  value={workspaceId}
                  disabled={disabled}
                  loading={workspaces.loading}
                  error={workspaces.error}
                  issue={workspaces.issue}
                  onRetry={workspaces.refresh}
                  onChange={setWorkspaceId}
                  onChooseDirectory={async (signal) => {
                    const item = await workspaces.choose(signal)
                    if (item) setWorkspaceId(item.id)
                  }}
                />
                {workspaceInvalid && (
                  <p className="text-destructive">
                    原工作区已移除，请重新选择。
                  </p>
                )}
              </Field>
              <Field data-invalid={modelInvalid || undefined}>
                <FieldTitle>模型与思考强度</FieldTitle>
                <ModelPicker
                  {...{
                    models: models.data.models,
                    labels: models.data.modelLabels,
                    catalog: models.data.modelCatalog,
                    thinkingByModel: models.data.modelThinking,
                  }}
                  value={selection}
                  thinking={thinkingLabels[effectiveThinking]}
                  disabled={disabled}
                  onChange={setSelection}
                  onThinkingChange={(label) => {
                    const level = levels.find(
                      (item) => thinkingLabels[item] === label
                    )
                    if (level) setThinking(level)
                  }}
                />
                {modelInvalid && (
                  <p className="text-destructive">原模型不可用，请重新选择。</p>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="schedule-permission">会话权限</FieldLabel>
                <Select
                  value={permissionMode}
                  disabled={disabled}
                  onValueChange={setPermissionMode}
                >
                  <SelectTrigger id="schedule-permission" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="read-only">只读</SelectItem>
                      <SelectItem value="workspace">工作区</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <TimingFields
                timing={timing}
                setTiming={setTiming}
                disabled={disabled}
              />
              {timingChanged && feasibleInput && !currentPreview && (
                <p
                  className="flex items-center gap-2 text-muted-foreground"
                  role="status"
                >
                  <Spinner />
                  正在计算下次运行时间…
                </p>
              )}
              {currentPreview?.issue && timingChanged && (
                <OperationFeedback
                  title="排期预览"
                  {...currentPreview.issue}
                  notify={false}
                  actions={
                    currentPreview.issue.recovery === "reload" && (
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setPreview(undefined)
                          setPreviewRevision((value) => value + 1)
                        }}
                      >
                        重新预览
                      </Button>
                    )
                  }
                />
              )}
              {next && (
                <p className="text-muted-foreground" role="status">
                  下次运行 · {formatScheduleTime(next, zone)}
                  {zone ? ` · ${zone}` : ""}
                </p>
              )}
              {!task && (
                <Field orientation="horizontal">
                  <Checkbox
                    id="schedule-enable"
                    checked={enabled}
                    disabled={disabled}
                    onCheckedChange={(checked) => setEnabled(checked === true)}
                  />
                  <FieldLabel htmlFor="schedule-enable">保存后启用</FieldLabel>
                </Field>
              )}
              {((!task && enabled) || task?.state === "active") && (
                <p className="text-muted-foreground">
                  Moon
                  在托盘中可继续运行。退出或休眠期间错过的排期，恢复后最多补跑最新一次。
                </p>
              )}
              {issue && (
                <OperationFeedback
                  title="任务保存"
                  {...issue}
                  notify={false}
                  actions={recovery}
                />
              )}
            </FieldGroup>
          </div>
          <SheetFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              取消
            </Button>
            <Button type="submit" disabled={disabled || !canSave}>
              {pending && <Spinner data-icon="inline-start" />}保存任务
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}

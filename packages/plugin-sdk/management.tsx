import { useState, type ElementType, type ReactNode } from "react"

export function createManagementUi({
  Button,
  Field,
  FieldLabel,
  Spinner,
  OperationFeedback,
  SettingsConfirmDialog,
}: Record<
  | "Button"
  | "Field"
  | "FieldLabel"
  | "Spinner"
  | "OperationFeedback"
  | "SettingsConfirmDialog",
  ElementType
>) {
  type Action = {
    label: string
    onClick: () => void
    kind?: "primary" | "secondary" | "danger"
    disabled?: boolean
    pendingLabel?: string
  }

  const variants = {
    primary: "default",
    secondary: "outline",
    danger: "destructive",
  } as const

  function ActionGroup({
    label,
    actions,
  }: {
    label: string
    actions: readonly (Action | false | undefined)[]
  }) {
    if (!actions.some(Boolean)) return null
    return (
      <div
        role="group"
        aria-label={label}
        className="flex min-w-0 flex-wrap items-center gap-2"
      >
        {actions.map(
          (action) =>
            action && (
              <Button
                key={action.label}
                type="button"
                size="sm"
                variant={variants[action.kind ?? "secondary"]}
                disabled={action.disabled || !!action.pendingLabel}
                aria-busy={!!action.pendingLabel}
                className="h-auto min-h-7 max-w-full py-1 wrap-anywhere whitespace-normal"
                onClick={action.onClick}
              >
                {action.pendingLabel && <Spinner aria-hidden />}
                {action.pendingLabel || action.label}
              </Button>
            )
        )}
      </div>
    )
  }

  function SettingRow({
    label,
    htmlFor,
    children,
  }: {
    label: string
    htmlFor: string
    children: ReactNode
  }) {
    return (
      <Field orientation="horizontal" className="min-w-0 flex-wrap gap-x-4">
        <FieldLabel htmlFor={htmlFor} className="min-w-0 wrap-anywhere">
          {label}
        </FieldLabel>
        <div className="ms-auto max-w-full min-w-0">{children}</div>
      </Field>
    )
  }

  function ConfigurationForm({
    children,
    dirty,
    saving,
    error,
    conflict,
    onSave,
    onCancel,
  }: {
    children: ReactNode
    dirty: boolean
    saving?: boolean
    error?: string
    conflict?: { message: string; onReload: () => void }
    onSave: () => void
    onCancel: () => void
  }) {
    const canSave = dirty && !saving && !conflict
    return (
      <form
        aria-busy={!!saving}
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          if (canSave) onSave()
        }}
      >
        <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3">
          {children}
        </fieldset>
        {conflict ? (
          <OperationFeedback
            notify={false}
            severity="warning"
            title="配置已变更"
            message={conflict.message}
            actions={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={conflict.onReload}
              >
                放弃草稿并重新加载
              </Button>
            }
          />
        ) : error ? (
          <OperationFeedback notify={false} title="保存失败" message={error} />
        ) : null}
        {(dirty || saving) && !conflict && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={onCancel}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={!canSave}>
              {saving && <Spinner aria-hidden />}
              {saving ? "正在保存…" : "保存"}
            </Button>
          </div>
        )}
      </form>
    )
  }

  const serviceStates = {
    running: "运行中",
    stopped: "已停止",
    external: "外部服务",
    unavailable: "不可用",
  }

  function ManagementHeader({
    name,
    status,
  }: {
    name: string
    status: string
  }) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm font-medium wrap-anywhere">{name}</strong>
        <span
          role="status"
          className="text-xs wrap-anywhere text-muted-foreground"
        >
          {status}
        </span>
      </div>
    )
  }

  function ServiceControls({
    name,
    state,
    pending,
    onOpen,
    onStart,
    onStop,
    onRestart,
  }: {
    name: string
    state: keyof typeof serviceStates
    pending?: "open" | "start" | "stop" | "restart"
    onOpen?: () => void
    onStart?: () => void
    onStop?: () => void
    onRestart?: () => void
  }) {
    const busy = !!pending
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <ManagementHeader name={name} status={serviceStates[state]} />
        <ActionGroup
          label={name + "操作"}
          actions={[
            state !== "unavailable" &&
              onOpen && {
                label: "打开",
                kind: "primary",
                onClick: onOpen,
                disabled: busy,
                pendingLabel: pending === "open" ? "正在打开…" : undefined,
              },
            state === "stopped" &&
              !onOpen &&
              onStart && {
                label: "启动",
                kind: "primary",
                onClick: onStart,
                disabled: busy,
                pendingLabel: pending === "start" ? "正在启动…" : undefined,
              },
            state === "running" &&
              onRestart && {
                label: "重启",
                onClick: onRestart,
                disabled: busy,
                pendingLabel: pending === "restart" ? "正在重启…" : undefined,
              },
            state === "running" &&
              onStop && {
                label: "停止",
                onClick: onStop,
                disabled: busy,
                pendingLabel: pending === "stop" ? "正在停止…" : undefined,
              },
          ]}
        />
      </div>
    )
  }

  type ProgramChange = {
    description: string
    onConfirm: () => void
  }

  function SoftwareControls({
    name,
    version,
    update,
    onInstall,
    onCheck,
    uninstall,
    pending,
    lockedReason,
  }: {
    name: string
    version: string | null
    update?: ProgramChange & { version: string }
    onInstall?: () => void
    onCheck?: () => void
    uninstall?: ProgramChange
    pending?: "install" | "update" | "check" | "uninstall"
    lockedReason?: string
  }) {
    const [confirmation, setConfirmation] = useState<{
      target: string
      operation: "uninstall" | "update"
    }>()
    const locked = !!pending || !!lockedReason
    const target = JSON.stringify([
      name,
      version,
      update?.version,
      update?.description,
      uninstall?.description,
    ])
    const removing = confirmation?.operation === "uninstall"
    const change = removing ? uninstall : update
    const actionLabel = removing ? "卸载" : "更新"
    // A changed target must not revive a previous confirmation when it reappears.
    if (confirmation && confirmation.target !== target)
      setConfirmation(undefined)
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <ManagementHeader name={name} status={version || "未安装"} />
        <ActionGroup
          label={name + "操作"}
          actions={[
            !version &&
              onInstall && {
                label: "安装",
                kind: "primary",
                onClick: onInstall,
                disabled: locked,
                pendingLabel: pending === "install" ? "正在安装…" : undefined,
              },
            !!version &&
              onCheck && {
                label: "检查更新",
                onClick: onCheck,
                disabled: !!pending,
                pendingLabel: pending === "check" ? "正在检查…" : undefined,
              },
            !!version &&
              update &&
              update.version !== version && {
                label: "更新至 " + update.version,
                kind: "primary",
                disabled: locked,
                onClick: () => setConfirmation({ target, operation: "update" }),
                pendingLabel: pending === "update" ? "正在更新…" : undefined,
              },
            !!version &&
              uninstall && {
                label: "卸载",
                kind: "danger",
                disabled: locked,
                onClick: () =>
                  setConfirmation({ target, operation: "uninstall" }),
                pendingLabel: pending === "uninstall" ? "正在卸载…" : undefined,
              },
          ]}
        />
        {lockedReason && (
          <p className="text-xs wrap-anywhere text-muted-foreground">
            {lockedReason}
          </p>
        )}
        <SettingsConfirmDialog
          value={
            confirmation?.target === target && change && version
              ? {
                  title: removing
                    ? "卸载 " + name + "？"
                    : "将 " + name + " 更新至 " + update?.version + "？",
                  description: change.description,
                  destructive: removing,
                  label: "确认" + actionLabel,
                  action: change.onConfirm,
                }
              : undefined
          }
          confirmDisabled={locked}
          onCancel={() => setConfirmation(undefined)}
          onConfirm={() => {
            if (locked || confirmation?.target !== target || !change) return
            setConfirmation(undefined)
            change.onConfirm()
          }}
        />
      </div>
    )
  }

  return {
    ActionGroup,
    ConfigurationForm,
    ServiceControls,
    SettingRow,
    SoftwareControls,
  }
}

import { useId, useState } from "react"
import { OperationFeedback } from "@/components/feedback/operation-feedback"
import {
  ActionGroup,
  ConfigurationForm,
  ServiceControls,
  SettingRow,
  SoftwareControls,
} from "@/components/operations/management"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Switch } from "@/components/ui/switch"
import type { GuidelineSpecimen, SpecimenMode } from "./design-guidelines-data"

type ExampleProps = { mode: SpecimenMode }

// Keep all effects inside the specimen. The controls are the same ones exposed by sdk.ui.
function ProgramExample({ mode }: ExampleProps) {
  const [version, setVersion] = useState<string | null>("1.0")
  const [checked, setChecked] = useState(false)
  const latest = "1.1"
  function change(next: string | null) {
    setVersion(next)
    setChecked(false)
  }
  if (mode === "bad")
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap justify-between gap-2">
          <strong>本地工具 1.0</strong>
          <span className="rounded-full bg-muted px-2">v1.0</span>
        </div>
        <p className="text-muted-foreground">当前安装的版本为 1.0</p>
      </div>
    )
  return (
    <div className="space-y-3">
      <SoftwareControls
        name="本地工具"
        version={version}
        onInstall={() => change(latest)}
        onCheck={() => setChecked(true)}
        update={
          checked && version !== latest
            ? {
                version: latest,
                description: "更新只影响本页示例，切换条目后重置。",
                onConfirm: () => change(latest),
              }
            : undefined
        }
        uninstall={{
          description: "仅移除示例中的程序，保留设置。",
          onConfirm: () => change(null),
        }}
      />
      {checked && version === latest && (
        <p role="status" className="text-muted-foreground">
          已是最新版本
        </p>
      )}
    </div>
  )
}

function LayoutExample({ mode }: ExampleProps) {
  const [saved, setSaved] = useState({ desktop: true, sound: false })
  const [draft, setDraft] = useState(saved)
  const id = useId()
  const bad = mode === "bad"
  const fields = (["desktop", "sound"] as const).map((key) => {
    const label = key === "desktop" ? "桌面通知" : "提示音"
    return (
      <div key={key}>
        <SettingRow label={label} htmlFor={id + key}>
          <Switch
            id={id + key}
            checked={draft[key]}
            onCheckedChange={(value) => setDraft({ ...draft, [key]: value })}
          />
        </SettingRow>
        {bad && (
          <p className="text-xs text-muted-foreground">
            使用右侧开关开启或关闭{label}。
          </p>
        )}
      </div>
    )
  })
  const dirty = draft.desktop !== saved.desktop || draft.sound !== saved.sound
  return (
    <ConfigurationForm
      dirty={dirty}
      onCancel={() => setDraft(saved)}
      onSave={() => setSaved(draft)}
    >
      {fields}
      {bad && (
        <p className="text-xs text-muted-foreground">
          如需保存修改，请点击保存按钮。
        </p>
      )}
    </ConfigurationForm>
  )
}

function ServiceExample({ mode }: ExampleProps) {
  const [running, setRunning] = useState(true)
  const [failed, setFailed] = useState(false)
  const [restarts, setRestarts] = useState(0)
  if (mode === "bad")
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>本机服务</strong>
          <span className="rounded-md border bg-background px-3 py-1 shadow-xs">
            运行中
          </span>
        </div>
        <span className="text-xs text-muted-foreground">重启</span>
      </div>
    )
  function restart() {
    if (!failed && restarts === 0) {
      setFailed(true)
      return
    }
    setFailed(false)
    setRestarts((count) => count + 1)
  }
  return (
    <div className="space-y-3">
      <ServiceControls
        name="本机服务"
        state={running ? "running" : "stopped"}
        onStart={() => setRunning(true)}
        onStop={() => {
          setRunning(false)
          setFailed(false)
          setRestarts(0)
        }}
        onRestart={failed ? undefined : restart}
      />
      {failed ? (
        <OperationFeedback
          notify={false}
          title="重启失败"
          message="端口暂时被占用。"
          actions={
            <Button type="button" size="sm" variant="outline" onClick={restart}>
              重试
            </Button>
          }
        />
      ) : (
        restarts > 0 && <p role="status">已重启 {restarts} 次</p>
      )}
    </div>
  )
}

function ActionExample({ mode }: ExampleProps) {
  const counts = { 今天: 3, "近 7 天": 18, "近 30 天": 64 }
  const [range, setRange] = useState({ label: "今天", count: counts["今天"] })
  return (
    <div className="space-y-3">
      <p role="status">
        {range.label}完成 {range.count} 项任务
      </p>
      {mode === "bad" ? (
        <div className="flex flex-wrap items-center gap-3" aria-hidden>
          <span className="rounded-full bg-primary-strong px-3 py-2 text-primary-foreground">
            今天
          </span>
          <span className="border px-2 py-1">近 7 天</span>
          <span className="text-xs underline">近 30 天</span>
        </div>
      ) : (
        <ActionGroup
          label="统计范围"
          actions={Object.entries(counts).map(([label, count]) => ({
            label,
            onClick: () => setRange({ label, count }),
          }))}
        />
      )}
    </div>
  )
}

function ProviderExample({ mode }: ExampleProps) {
  const [provider, setProvider] = useState("pet-b")
  const available = mode === "good" || provider === "pet-a"
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap justify-between gap-2">
        <strong>桌面浮窗</strong>
        <code>{provider}</code>
      </div>
      <p
        role="status"
        className={available ? "text-status-success" : "text-destructive"}
      >
        {available ? "浮窗已连接" : "找不到 pet-a，浮窗不可用"}
      </p>
      <ActionGroup
        label="浮窗提供方"
        actions={[
          {
            label: provider === "pet-a" ? "更换插件" : "换回原插件",
            onClick: () =>
              setProvider(provider === "pet-a" ? "pet-b" : "pet-a"),
          },
        ]}
      />
    </div>
  )
}

function IndependentExample({ mode }: ExampleProps) {
  const [connected, setConnected] = useState(false)
  const [saves, setSaves] = useState(0)
  const [sent, setSent] = useState(0)
  const id = useId()
  const canSave = connected || mode === "good"
  return (
    <div className="space-y-4">
      <SettingRow label="连接 Moon" htmlFor={id}>
        <Switch id={id} checked={connected} onCheckedChange={setConnected} />
      </SettingRow>
      <div className="space-y-3 border-t pt-3">
        <strong>项目周报.md</strong>
        <ActionGroup
          label="文档操作"
          actions={[
            {
              label: "保存草稿",
              disabled: !canSave,
              onClick: () => setSaves((n) => n + 1),
            },
            {
              label: "发送到会话",
              disabled: !connected,
              onClick: () => setSent((n) => n + 1),
            },
          ]}
        />
        <p role="status" className="text-xs text-muted-foreground">
          {canSave
            ? saves
              ? "已保存 " + saves + " 次"
              : "可保存"
            : "无法保存"}{" "}
          ·{" "}
          {connected
            ? sent
              ? "已发送 " + sent + " 次"
              : "可发送到会话"
            : "会话不可用"}
        </p>
      </div>
    </div>
  )
}

function RuntimeExample({ mode }: ExampleProps) {
  const [open, setOpen] = useState(false)
  const [opens, setOpens] = useState(0)
  const eager = mode === "bad"
  const instances = eager ? 1 + opens : Number(open)
  return (
    <div className="space-y-3">
      <ServiceControls
        name="本地预览"
        state={instances ? "running" : "stopped"}
        onOpen={
          open
            ? undefined
            : () => {
                setOpen(true)
                setOpens((n) => n + 1)
              }
        }
        onStop={open ? () => setOpen(false) : undefined}
      />
      <p role="status" className="border-t pt-3 text-xs text-muted-foreground">
        {open ? "预览已打开" : opens ? "预览已关闭" : "尚未打开预览"} · 存活实例{" "}
        {instances}
      </p>
    </div>
  )
}

function PermissionExample({ mode }: ExampleProps) {
  const [edit, setEdit] = useState(true)
  const [remove, setRemove] = useState(false)
  const id = useId()
  const bundled = mode === "bad"
  const canRemove = bundled ? edit : remove
  return (
    <div className="space-y-3">
      <SettingRow
        label={bundled ? "笔记管理" : "新建与编辑"}
        htmlFor={id + "edit"}
      >
        <Switch id={id + "edit"} checked={edit} onCheckedChange={setEdit} />
      </SettingRow>
      {!bundled && (
        <SettingRow label="永久删除" htmlFor={id + "remove"}>
          <Switch
            id={id + "remove"}
            checked={remove}
            onCheckedChange={setRemove}
          />
        </SettingRow>
      )}
      <p role="status" className="border-t pt-3">
        {edit ? "可编辑" : "不可编辑"} ·{" "}
        <span className={canRemove ? "text-destructive" : undefined}>
          {canRemove ? "可永久删除" : "不可删除"}
        </span>
      </p>
      {bundled ? (
        <code className="block text-xs">edit(id, text) · delete(id)</code>
      ) : (
        <Collapsible>
          <CollapsibleTrigger
            render={
              <Button type="button" size="sm" variant="outline">
                编辑参数
              </Button>
            }
          />
          <CollapsibleContent>
            <pre className="mt-2 text-xs wrap-anywhere whitespace-pre-wrap">
              {JSON.stringify(
                { operation: "edit", args: { id: "1", text: "周报" } },
                null,
                2
              )}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

const examples = {
  "single-fact": ProgramExample,
  "layout-over-copy": LayoutExample,
  "appearance-is-semantics": ServiceExample,
  "same-level-same-form": ActionExample,
  "plugin-boundary": ProviderExample,
  "independent-app": IndependentExample,
  "on-demand": RuntimeExample,
  permissions: PermissionExample,
} satisfies Record<GuidelineSpecimen["id"], React.ComponentType<ExampleProps>>

export function GuidelineSpecimenCanvas({
  item,
  mode,
}: {
  item: GuidelineSpecimen
  mode: SpecimenMode
}) {
  const Example = examples[item.id]
  return (
    <>
      <div className="vocab-canvas-viewport">
        <div className="vocab-specimen-enter">
          <div className="vocab-demo-card vocab-scenario">
            <Example mode={mode} />
          </div>
        </div>
      </div>
      <div className="vocab-caption" aria-live="polite">
        {mode === "bad" ? item.compare.badCaption : item.compare.goodCaption}
      </div>
    </>
  )
}

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Play,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react"
import { cn } from "cn"
import type { GuidelineSpecimen, SpecimenMode } from "./design-guidelines-data"

type SpecimenProps = {
  id: Exclude<GuidelineSpecimen["id"], "plugin-boundary" | "independent-app">
  mode: SpecimenMode
}

function SingleFactSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  const models = ["Claude Sonnet", "GPT-5", "Gemini Pro"]
  return (
    <div className="vocab-demo-card w-full max-w-[336px] p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium text-foreground">
            已启用模型
          </span>
          <span
            className={cn(
              "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums transition-all duration-250",
              isBad
                ? "scale-100 opacity-100"
                : "pointer-events-none w-0 scale-75 overflow-hidden px-0 opacity-0"
            )}
          >
            3 项
          </span>
        </div>
        <span
          className={cn(
            "text-[12px] text-muted-foreground tabular-nums transition-all duration-250",
            isBad ? "opacity-100" : "pointer-events-none opacity-0"
          )}
        >
          共 3 个
        </span>
      </div>
      <div
        className={cn(
          "overflow-hidden transition-all duration-250",
          isBad ? "mt-1 max-h-10 opacity-100" : "mt-0 max-h-0 opacity-0"
        )}
      >
        <p className="text-[12px] leading-4 text-muted-foreground">
          当前已配置 3 个可用模型，共 3 条记录。
        </p>
      </div>
      <ul className="mt-3 divide-y divide-border/70 border-t border-border/70">
        {models.map((name) => (
          <li
            key={name}
            className="flex items-center justify-between py-2 text-[13px] text-foreground last:pb-0"
          >
            <span>{name}</span>
            <span className="size-1.5 rounded-full bg-emerald-500/85" />
          </li>
        ))}
      </ul>
    </div>
  )
}

function LayoutOverCopySpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[336px] p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] leading-5 font-medium text-foreground">
            自动保存会话草稿
          </div>
          <div
            className={cn(
              "overflow-hidden transition-all duration-250",
              isBad ? "mt-1 max-h-16 opacity-100" : "mt-0 max-h-0 opacity-0"
            )}
          >
            <p className="text-[12px] leading-[18px] text-muted-foreground">
              这个开关用于设置是否自动保存会话草稿。
            </p>
          </div>
        </div>
        <div
          aria-hidden="true"
          className="mt-0.5 flex h-5 w-9 shrink-0 items-center justify-end rounded-full bg-primary p-0.5"
        >
          <span className="size-4 rounded-full bg-primary-foreground shadow-xs" />
        </div>
      </div>
      <div className="mt-3 flex items-start justify-between gap-4 border-t border-border/70 pt-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] leading-5 font-medium text-foreground">
            跟随系统主题
          </div>
          <div
            className={cn(
              "overflow-hidden transition-all duration-250",
              isBad ? "mt-1 max-h-16 opacity-100" : "mt-0 max-h-0 opacity-0"
            )}
          >
            <p className="text-[12px] leading-[18px] text-muted-foreground">
              启用此开关可让界面外观随操作系统浅色与深色模式自动切换。
            </p>
          </div>
        </div>
        <div
          aria-hidden="true"
          className="mt-0.5 flex h-5 w-9 shrink-0 items-center justify-start rounded-full bg-muted p-0.5"
        >
          <span className="size-4 rounded-full bg-card shadow-xs" />
        </div>
      </div>
    </div>
  )
}

function EarnItsKeepSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  const pills = ["单一事实", "语义同形", "对齐平衡"]
  const items = ["同一事实只呈现一次", "外观即语义", "像素取整", "视觉平衡"]
  return (
    <div className="vocab-demo-card w-full max-w-[336px] p-4">
      <div className="text-[13px] font-medium text-foreground">规范清单</div>
      <div
        className={cn(
          "overflow-hidden transition-all duration-250",
          isBad ? "mt-2.5 max-h-12 opacity-100" : "mt-0 max-h-0 opacity-0"
        )}
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">跳转到</span>
          {pills.map((label, index) => (
            <span
              key={label}
              className={cn(
                "rounded-full border px-2 py-0.5 text-[11px]",
                index === 0
                  ? "border-border bg-muted font-medium text-foreground"
                  : "border-border/70 bg-background text-muted-foreground"
              )}
            >
              {label}
            </span>
          ))}
        </div>
      </div>
      <ul className="mt-3 divide-y divide-border/70 border-t border-border/70">
        {items.map((name, index) => (
          <li
            key={name}
            className={cn(
              "flex items-center justify-between py-2 text-[13px] last:pb-0",
              index === 0
                ? "font-medium text-foreground"
                : "text-muted-foreground"
            )}
          >
            <span>{name}</span>
            {index === 0 && (
              <span className="size-1.5 rounded-full bg-foreground/70" />
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function AppearanceSemanticsSpecimen({ mode }: { mode: SpecimenMode }) {
  const [restarts, setRestarts] = useState(0)
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[336px] p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[13px] font-medium text-foreground">
            本机服务
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
            127.0.0.1:4310
          </div>
        </div>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 text-[12px] transition-all duration-250",
            isBad
              ? "h-7 rounded-md border border-border bg-background px-2.5 font-medium text-foreground shadow-2xs"
              : "px-0 py-0 text-muted-foreground"
          )}
        >
          <span className="size-1.5 rounded-full bg-emerald-500" />
          运行中
        </span>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-border/70 pt-3">
        <span role="status" className="text-[12px] text-muted-foreground">
          {restarts ? `已模拟重启 ${restarts} 次` : "上次检查 刚刚"}
        </span>
        <Button
          type="button"
          size="sm"
          variant={isBad ? "ghost" : "outline"}
          className={
            isBad ? "px-1 text-xs font-normal text-muted-foreground" : ""
          }
          onClick={() => setRestarts((count) => count + 1)}
        >
          重启服务
        </Button>
      </div>
    </div>
  )
}

function SameLevelFormSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[336px] p-4">
      <div className="text-[12px] text-muted-foreground">记录操作</div>
      <div className="mt-3 flex items-center gap-2">
        <span
          className={cn(
            "inline-flex items-center justify-center gap-1.5 text-[12px] font-medium transition-all duration-250",
            isBad
              ? "h-8 rounded-full bg-primary px-3.5 text-primary-foreground"
              : "h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-foreground shadow-2xs"
          )}
        >
          <Download className="size-3.5" />
          导出
        </span>
        <span
          className={cn(
            "inline-flex items-center justify-center gap-1.5 text-[12px] font-medium transition-all duration-250",
            isBad
              ? "h-7 rounded-none border border-border bg-muted px-2.5 text-foreground"
              : "h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-foreground shadow-2xs"
          )}
        >
          <Copy className="size-3.5" />
          复制
        </span>
        <span
          className={cn(
            "inline-flex items-center justify-center gap-1.5 text-[12px] font-medium transition-all duration-250",
            isBad
              ? "h-6 px-1.5 text-muted-foreground underline underline-offset-4"
              : "h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-foreground shadow-2xs"
          )}
        >
          <RotateCcw className="size-3.5" />
          重置
        </span>
      </div>
      <div className="mt-3 flex items-center justify-between font-mono text-[11px] text-muted-foreground/80 tabular-nums">
        <span>{isBad ? "胶囊 32px" : "统一 32px"}</span>
        <span>{isBad ? "直角 28px" : "圆角 6px"}</span>
        <span>{isBad ? "文本链 24px" : "同级描边"}</span>
      </div>
    </div>
  )
}

function PixelRoundingSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card flex w-full max-w-[336px] flex-col items-center gap-4 px-5 py-6">
      <div
        className={cn(
          "inline-flex items-center rounded-md border border-border bg-background text-[13px] font-medium text-foreground shadow-2xs transition-all duration-250",
          isBad
            ? "h-[27.5px] gap-[5.5px] px-[11.3px]"
            : "h-[28px] gap-[8px] px-[12px]"
        )}
      >
        <Sparkles
          className={cn(
            "shrink-0 text-primary transition-all duration-250",
            isBad ? "size-[13.5px] translate-y-[0.5px]" : "size-[14px]"
          )}
        />
        <span>快速整理</span>
      </div>
      <div className="grid w-full grid-cols-3 gap-2 border-t border-border/70 pt-3 text-center font-mono text-[11px] text-muted-foreground tabular-nums">
        <div className="rounded-md bg-muted/45 py-1.5">
          <div className="text-[10px] opacity-70">高</div>
          <div className="mt-0.5 text-foreground">
            {isBad ? "27.5px" : "28px"}
          </div>
        </div>
        <div className="rounded-md bg-muted/45 py-1.5">
          <div className="text-[10px] opacity-70">间距</div>
          <div className="mt-0.5 text-foreground">
            {isBad ? "5.5px" : "8px"}
          </div>
        </div>
        <div className="rounded-md bg-muted/45 py-1.5">
          <div className="text-[10px] opacity-70">边距</div>
          <div className="mt-0.5 text-foreground">
            {isBad ? "11.3px" : "12px"}
          </div>
        </div>
      </div>
    </div>
  )
}

function SameRowHeightSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[344px] p-4">
      <div className="relative py-2">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-2 border-t border-dashed border-border"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-2 border-b border-dashed border-border"
        />
        <div className="flex items-center gap-2">
          <div
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-[12px] text-muted-foreground transition-all duration-250",
              isBad ? "h-[36px]" : "h-[32px]"
            )}
          >
            <Search className="size-3.5 shrink-0" />
            <span className="truncate">搜索会话</span>
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-[12px] text-foreground transition-all duration-250",
              isBad ? "h-[30px]" : "h-[32px]"
            )}
          >
            <span>全部</span>
            <ChevronDown className="size-3.5 opacity-60" />
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-all duration-250",
              isBad ? "h-[26px]" : "h-[32px]"
            )}
          >
            新建
          </div>
        </div>
      </div>
      <div className="mt-2 grid grid-cols-[1fr_auto_auto] gap-2 font-mono text-[11px] text-muted-foreground/80 tabular-nums">
        <span className="text-center">{isBad ? "36px" : "32px"}</span>
        <span className="w-[58px] text-center">{isBad ? "30px" : "32px"}</span>
        <span className="w-[48px] text-center">{isBad ? "26px" : "32px"}</span>
      </div>
    </div>
  )
}

function EdgeAlignmentSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card relative w-full max-w-[336px] px-5 py-4">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-2 left-5 border-l border-dashed border-border"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-2 right-5 border-r border-dashed border-border"
      />
      <div
        className={cn(
          "text-[13px] font-medium text-foreground transition-transform duration-250",
          isBad ? "translate-x-[6px]" : "translate-x-0"
        )}
      >
        连接配置
      </div>
      <div className="mt-2.5 rounded-md border border-border bg-background p-3">
        <div className="flex items-center justify-between text-[12px]">
          <span className="text-muted-foreground">默认端口</span>
          <span className="font-mono text-foreground tabular-nums">4310</span>
        </div>
      </div>
      <div
        className={cn(
          "mt-3 flex justify-end transition-transform duration-250",
          isBad ? "translate-x-[8px]" : "translate-x-0"
        )}
      >
        <span className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-[12px] font-medium text-primary-foreground">
          <Check className="size-3.5" />
          保存
        </span>
      </div>
    </div>
  )
}

function VisualBalanceSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card flex w-full max-w-[336px] items-center justify-center gap-7 px-6 py-7">
      <div className="relative flex size-16 items-center justify-center rounded-full border border-border bg-background shadow-2xs">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-2 left-1/2 border-l border-dashed border-border"
        />
        <Play
          className={cn(
            "size-6 fill-foreground text-foreground transition-transform duration-250",
            isBad ? "translate-x-0" : "translate-x-[1.5px]"
          )}
        />
      </div>
      <div className="space-y-1.5 text-left">
        <div className="text-[13px] font-medium text-foreground">
          {isBad ? "外框几何居中" : "光学重心居中"}
        </div>
        <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {isBad ? "translateX(0px)" : "translateX(+1.5px)"}
        </div>
        <div className="text-[12px] leading-4 text-muted-foreground">
          {isBad ? "三角形左侧更重，视觉偏左" : "向右轻移补偿重心，肉眼更稳"}
        </div>
      </div>
    </div>
  )
}

type ExampleProps = Pick<SpecimenProps, "mode">

function PluginBoundarySpecimen({
  mode,
  swapped,
  onSwap,
}: ExampleProps & { swapped: boolean; onSwap: () => void }) {
  const connected = !swapped || mode === "good"
  return (
    <div className="vocab-demo-card vocab-scenario">
      <div className="flex items-center justify-between gap-2">
        <strong>桌面浮窗</strong>
        <Button size="sm" variant="outline" onClick={onSwap}>
          {swapped ? "换回原插件" : "更换插件"}
        </Button>
      </div>
      <div className="my-4 flex flex-col items-center">
        <code className="rounded-md bg-muted px-3 py-2">
          {mode === "bad" ? 'plugin("pet-a")' : 'capability("petOverlay")'}
        </code>
        <span
          aria-hidden
          className={cn(
            "h-5 border-l-2",
            connected
              ? "border-status-success"
              : "border-dashed border-destructive"
          )}
        />
        <code className="rounded-md border px-3 py-2">
          {swapped ? "pet-b" : "pet-a"}
        </code>
      </div>
      <p
        role="status"
        className={connected ? "text-status-success" : "text-destructive"}
      >
        {connected ? "浮窗已连接" : "找不到 pet-a，浮窗不可用"}
      </p>
    </div>
  )
}

function IndependentAppSpecimen({
  mode,
  connected,
  setConnected,
}: ExampleProps & {
  connected: boolean
  setConnected: (value: boolean) => void
}) {
  const canSave = connected || mode === "good"
  return (
    <div className="vocab-demo-card vocab-scenario">
      <label className="flex items-center justify-between gap-3">
        连接 Moon
        <Switch size="sm" checked={connected} onCheckedChange={setConnected} />
      </label>
      <div className="mt-4 rounded-lg border p-3">
        <strong>项目周报.md</strong>
        <div className="my-3 space-y-1.5" aria-hidden>
          <div className="h-1.5 rounded bg-muted" />
          <div className="h-1.5 w-2/3 rounded bg-muted" />
        </div>
        <div role="status" className="flex flex-wrap justify-between gap-2">
          <span
            className={canSave ? "text-status-success" : "text-destructive"}
          >
            {canSave ? "草稿已保存" : "保存失败"}
          </span>
          <span className="text-muted-foreground">
            {connected ? "可发送到会话" : "会话不可用"}
          </span>
        </div>
      </div>
    </div>
  )
}

function StartupSpecimen({ mode }: ExampleProps) {
  const [opened, setOpened] = useState(false)
  const eager = mode === "bad"
  return (
    <div className="vocab-demo-card vocab-scenario">
      <div className="flex items-center justify-between gap-2">
        <strong>启动顺序</strong>
        <Button variant="outline" size="sm" onClick={() => setOpened(!opened)}>
          {opened ? "回到启动时" : "打开笔记"}
        </Button>
      </div>
      <div
        className="mt-4 grid grid-cols-[auto_1fr] items-center gap-2 text-xs"
        role="status"
      >
        <span>主窗口</span>
        <div className="vocab-timeline">
          <span className="col-span-2">建窗</span>
        </div>
        <span>工作台</span>
        <div className="vocab-timeline">
          {eager || opened ? (
            <span
              className={cn(
                "col-span-4",
                eager ? "col-start-3" : "col-start-5"
              )}
            >
              加载笔记
            </span>
          ) : (
            <em className="col-span-full text-center text-muted-foreground not-italic">
              未启动
            </em>
          )}
        </div>
        <span>对话</span>
        <div className="vocab-timeline">
          <span
            className={cn("col-end-10", eager ? "col-start-7" : "col-start-3")}
          >
            可输入
          </span>
        </div>
      </div>
    </div>
  )
}

function ReleaseSpecimen({ mode }: ExampleProps) {
  const [steps, setSteps] = useState(2)
  const open = steps % 2 === 1
  const alive = mode === "bad" ? Math.ceil(steps / 2) : Number(open)
  return (
    <div className="vocab-demo-card vocab-scenario">
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="outline" onClick={() => setSteps(steps + 1)}>
          {open ? "关闭浮窗" : "打开浮窗"}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="重置示例"
          onClick={() => setSteps(0)}
        >
          <RotateCcw />
        </Button>
      </div>
      <div role="status" className="mt-4">
        <div className="flex justify-between gap-2">
          <span>{open ? "浮窗可见" : "浮窗已关闭"}</span>
          <span className="font-mono">WebView × {alive}</span>
        </div>
        <div
          className="mt-2 flex h-12 items-center gap-1 rounded-md bg-muted px-2"
          aria-hidden
        >
          {Array.from({ length: Math.min(8, alive) }, (_, i) => (
            <span
              key={i}
              className={cn(
                "h-7 w-8 rounded border border-t-4 bg-background",
                open && i === 0
                  ? "border-foreground/60"
                  : "border-destructive/50"
              )}
            />
          ))}
          {alive > 8 && <span>+{alive - 8}</span>}
        </div>
      </div>
    </div>
  )
}

const noteInputs = [
  ["read_document", "documentId, versionId?, targets?, cursor?"],
  ["create_version", "documentId, baseRevision, summary?"],
  ["compare_versions", "documentId, leftVersionId, rightVersionId"],
  [
    "list_comments",
    "documentId?, commentId?, versionId?, status?, authorActor?, cursor?",
  ],
] as const

function DiscoverySpecimen({ mode }: ExampleProps) {
  const [expanded, setExpanded] = useState(false)
  const [reads, setReads] = useState(0)
  const flat = mode === "bad"
  return (
    <div className="vocab-demo-card vocab-scenario">
      <strong>读取一篇笔记</strong>
      <div className="mt-3 space-y-2 font-mono text-xs">
        {flat ? (
          noteInputs.map(([name, args]) => (
            <p key={name}>
              {name}
              <span className="text-muted-foreground">({args})</span>
            </p>
          ))
        ) : (
          <>
            <p>notes-workbench__help</p>
            <p>notes-workbench__read · 只读</p>
            <p>notes-workbench__run · 写入</p>
            <Button
              variant="outline"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "收起参数" : "查询 read_document"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="block"
              onClick={() => setReads((n) => n + 1)}
            >
              直接读取笔记
            </Button>
            {reads > 0 && (
              <p role="status">
                通过 read 模拟读取 {reads} 次，未调用写入工具。
              </p>
            )}
            {expanded && (
              <p className="rounded bg-muted p-2">
                read_document({noteInputs[0][1]})
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function PermissionSpecimen({ mode }: ExampleProps) {
  const [write, setWrite] = useState(true)
  const [remove, setRemove] = useState(false)
  const bundled = mode === "bad"
  return (
    <div className="vocab-demo-card vocab-scenario">
      <strong>Memos 工具授权</strong>
      <div className="mt-3 divide-y border-y">
        <label className="flex items-center justify-between gap-2 py-3">
          <code>memos__run</code>
          <Switch size="sm" checked={write} onCheckedChange={setWrite} />
        </label>
        {!bundled && (
          <label className="flex items-center justify-between gap-2 py-3">
            <code>memos__delete_memo</code>
            <Switch size="sm" checked={remove} onCheckedChange={setRemove} />
          </label>
        )}
      </div>
      <div role="status" className="mt-3 flex justify-between gap-2">
        <span>{write ? "可新建、编辑" : "不可新建、编辑"}</span>
        {(bundled ? write : remove) ? (
          <span className="text-destructive">可永久删除</span>
        ) : (
          <span>不可删除</span>
        )}
      </div>
    </div>
  )
}

export function GuidelineSpecimenCanvas({
  item,
  mode,
}: {
  item: GuidelineSpecimen
  mode: SpecimenMode
}) {
  const [swapped, setSwapped] = useState(true)
  const [connected, setConnected] = useState(false)
  let caption: string =
    mode === "bad" ? item.compare.badCaption : item.compare.goodCaption
  let demo
  if (item.id === "plugin-boundary") {
    demo = (
      <PluginBoundarySpecimen
        mode={mode}
        swapped={swapped}
        onSwap={() => setSwapped(!swapped)}
      />
    )
    if (!swapped)
      caption =
        mode === "bad"
          ? "原插件仍在，指定 ID 可以连接。更换插件后再看结果。"
          : "原插件提供浮窗能力。更换提供方后，核心仍按同一契约连接。"
  } else if (item.id === "independent-app") {
    demo = (
      <IndependentAppSpecimen
        mode={mode}
        connected={connected}
        setConnected={setConnected}
      />
    )
    if (connected)
      caption =
        mode === "bad"
          ? "保存和发送都经过 Moon。断开连接可查看影响。"
          : "工作台自行保存，发送到会话时才调用 Moon。"
  } else {
    demo = <Specimen id={item.id} mode={mode} />
  }
  return (
    <>
      <div className="vocab-canvas-viewport">
        <div className="vocab-specimen-enter">{demo}</div>
      </div>
      <div className="vocab-caption" aria-live="polite">
        {caption}
      </div>
    </>
  )
}

function Specimen({ id, mode }: SpecimenProps) {
  switch (id) {
    case "on-demand":
      return <StartupSpecimen mode={mode} />
    case "release":
      return <ReleaseSpecimen mode={mode} />
    case "discovery":
      return <DiscoverySpecimen mode={mode} />
    case "permissions":
      return <PermissionSpecimen mode={mode} />
    case "single-fact":
      return <SingleFactSpecimen mode={mode} />
    case "layout-over-copy":
      return <LayoutOverCopySpecimen mode={mode} />
    case "earn-its-keep":
      return <EarnItsKeepSpecimen mode={mode} />
    case "appearance-is-semantics":
      return <AppearanceSemanticsSpecimen mode={mode} />
    case "same-level-same-form":
      return <SameLevelFormSpecimen mode={mode} />
    case "pixel-rounding":
      return <PixelRoundingSpecimen mode={mode} />
    case "same-row-height":
      return <SameRowHeightSpecimen mode={mode} />
    case "edge-alignment":
      return <EdgeAlignmentSpecimen mode={mode} />
    case "visual-balance":
      return <VisualBalanceSpecimen mode={mode} />
  }
}

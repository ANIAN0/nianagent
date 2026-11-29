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
  id: GuidelineSpecimen["id"]
  mode: SpecimenMode
}

function SingleFactSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  const models = ["Claude Sonnet", "GPT-5", "Gemini Pro"]
  return (
    <div className="vocab-demo-card w-full max-w-[316px] p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[13px] font-medium text-foreground">
            已启用模型
          </span>
          <span
            className={cn(
              "inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-all duration-250",
              isBad
                ? "vocab-measure-pill opacity-100 scale-100"
                : "pointer-events-none w-0 scale-75 overflow-hidden px-0 opacity-0"
            )}
          >
            3 项
          </span>
        </div>
        <span
          className={cn(
            "text-[11px] tabular-nums transition-all duration-250",
            isBad
              ? "vocab-measure-text opacity-100"
              : "pointer-events-none opacity-0"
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
        <p className="vocab-measure-box rounded px-1.5 py-0.5 text-[11px] leading-4">
          当前已配置 3 个可用模型，共 3 条记录。
        </p>
      </div>
      <ul className="mt-2.5 divide-y divide-border/70 border-t border-border/70">
        {models.map((name) => (
          <li
            key={name}
            className="flex items-center justify-between py-2 text-[12px] text-foreground last:pb-0"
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
    <div className="vocab-demo-card w-full max-w-[316px] p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium leading-5 text-foreground">
            自动保存会话草稿
          </div>
          <div
            className={cn(
              "overflow-hidden transition-all duration-250",
              isBad ? "mt-1.5 max-h-16 opacity-100" : "mt-0 max-h-0 opacity-0"
            )}
          >
            <p className="vocab-measure-box rounded px-1.5 py-1 text-[11px] leading-4">
              开启后，系统将在输入时自动保存草稿内容；关闭后需手动保留。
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
          <div className="text-[13px] font-medium leading-5 text-foreground">
            跟随系统主题
          </div>
          <div
            className={cn(
              "overflow-hidden transition-all duration-250",
              isBad ? "mt-1.5 max-h-16 opacity-100" : "mt-0 max-h-0 opacity-0"
            )}
          >
            <p className="vocab-measure-box rounded px-1.5 py-1 text-[11px] leading-4">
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

function AppearanceSemanticsSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[316px] p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[13px] font-medium text-foreground">
            本机服务
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
            127.0.0.1:4310
          </div>
        </div>
        <div className="relative flex flex-col items-end">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-[12px] transition-all duration-250",
              isBad
                ? "vocab-measure-box rounded-lg px-2.5 py-1 font-medium shadow-xs"
                : "px-0 py-0 text-muted-foreground"
            )}
          >
            <span className="size-1.5 rounded-full bg-emerald-500" />
            运行中
          </span>
          {isBad && (
            <span className="vocab-measure-tag mt-1">像按钮但不可点</span>
          )}
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-border/70 pt-3">
        <span className="text-[11px] text-muted-foreground">上次检查 刚刚</span>
        <div className="flex flex-col items-end">
          <span
            className={cn(
              "inline-flex items-center gap-1 text-[12px] transition-all duration-250",
              isBad
                ? "vocab-measure-text px-1 py-0.5 font-normal"
                : "h-7 rounded-md border border-border bg-background px-2.5 font-medium text-foreground shadow-2xs"
            )}
          >
            重启服务
          </span>
          {isBad && (
            <span className="vocab-measure-tag mt-1">可点却像纯文本</span>
          )}
        </div>
      </div>
    </div>
  )
}

function SameLevelFormSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[316px] p-4">
      <div className="text-[11px] text-muted-foreground">记录操作</div>
      <div className="mt-3 flex items-center gap-2">
        <span
          className={cn(
            "inline-flex items-center justify-center gap-1.5 text-[12px] font-medium transition-all duration-250",
            isBad
              ? "vocab-measure-box h-8 rounded-full px-3.5"
              : "h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-foreground"
          )}
        >
          <Download className="size-3.5" />
          导出
        </span>
        <span
          className={cn(
            "inline-flex items-center justify-center gap-1.5 text-[12px] font-medium transition-all duration-250",
            isBad
              ? "vocab-measure-box h-7 rounded-none px-2"
              : "h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-foreground"
          )}
        >
          <Copy className="size-3.5" />
          复制
        </span>
        <span
          className={cn(
            "inline-flex items-center justify-center gap-1.5 text-[12px] font-medium transition-all duration-250",
            isBad
              ? "vocab-measure-text h-6 underline underline-offset-4 px-1"
              : "h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-foreground"
          )}
        >
          <RotateCcw className="size-3.5" />
          重置
        </span>
      </div>
      <div
        className={cn(
          "mt-2.5 flex items-center justify-between font-mono text-[10px] tabular-nums transition-opacity duration-250",
          isBad ? "vocab-measure-text opacity-100" : "text-muted-foreground/75"
        )}
      >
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
    <div className="vocab-demo-card flex w-full max-w-[316px] flex-col items-center gap-3.5 px-5 py-6">
      <div className="relative flex items-center">
        <div
          className={cn(
            "inline-flex items-center rounded-md border border-border bg-background text-[12px] font-medium text-foreground transition-all duration-250",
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
        {isBad && (
          <span className="vocab-measure-tag ml-2 font-mono tabular-nums">
            27.5px
          </span>
        )}
      </div>
      <div className="grid w-full grid-cols-3 gap-2 border-t border-border/70 pt-3 text-center font-mono text-[11px] tabular-nums">
        <div className={cn("rounded py-1", isBad && "vocab-measure-box")}>
          <div className="text-[10px] opacity-70">高</div>
          <div>{isBad ? "27.5px" : "28px"}</div>
        </div>
        <div className={cn("rounded py-1", isBad && "vocab-measure-box")}>
          <div className="text-[10px] opacity-70">间距</div>
          <div>{isBad ? "5.5px" : "8px"}</div>
        </div>
        <div className={cn("rounded py-1", isBad && "vocab-measure-box")}>
          <div className="text-[10px] opacity-70">边距</div>
          <div>{isBad ? "11.3px" : "12px"}</div>
        </div>
      </div>
    </div>
  )
}

function SameRowHeightSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card w-full max-w-[324px] p-4">
      <div className="relative py-2">
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 top-2 border-t border-dashed transition-opacity duration-250",
            isBad ? "vocab-measure-border opacity-100" : "border-primary/35 opacity-60"
          )}
        />
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-2 border-b border-dashed transition-opacity duration-250",
            isBad ? "vocab-measure-border opacity-100" : "border-primary/35 opacity-60"
          )}
        />
        <div className="flex items-center gap-2">
          <div
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-[12px] text-muted-foreground transition-all duration-250",
              isBad ? "vocab-measure-box h-[36px]" : "h-[32px]"
            )}
          >
            <Search className="size-3.5 shrink-0" />
            <span className="truncate">搜索会话</span>
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-[12px] text-foreground transition-all duration-250",
              isBad ? "vocab-measure-box h-[30px]" : "h-[32px]"
            )}
          >
            <span>全部</span>
            <ChevronDown className="size-3.5 opacity-60" />
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center rounded-md bg-primary px-2.5 text-[12px] font-medium text-primary-foreground transition-all duration-250",
              isBad ? "h-[26px]" : "h-[32px]"
            )}
          >
            新建
          </div>
        </div>
      </div>
      <div
        className={cn(
          "mt-2 grid grid-cols-[1fr_auto_auto] gap-2 font-mono text-[10px] tabular-nums",
          isBad ? "vocab-measure-text" : "text-muted-foreground/75"
        )}
      >
        <span className="text-center">{isBad ? "36px" : "32px"}</span>
        <span className="w-[58px] text-center">{isBad ? "30px" : "32px"}</span>
        <span className="w-[44px] text-center">{isBad ? "26px" : "32px"}</span>
      </div>
    </div>
  )
}

function EdgeAlignmentSpecimen({ mode }: { mode: SpecimenMode }) {
  const isBad = mode === "bad"
  return (
    <div className="vocab-demo-card relative w-full max-w-[316px] px-5 py-4">
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-2 left-5 border-l border-dashed transition-colors duration-250",
          isBad ? "vocab-measure-border" : "border-primary/35"
        )}
      />
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-2 right-5 border-r border-dashed transition-colors duration-250",
          isBad ? "vocab-measure-border" : "border-primary/35"
        )}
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
          "mt-2.5 flex justify-end transition-transform duration-250",
          isBad ? "translate-x-[8px]" : "translate-x-0"
        )}
      >
        <span
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[12px] font-medium",
            isBad
              ? "vocab-measure-box"
              : "bg-primary text-primary-foreground"
          )}
        >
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
    <div className="vocab-demo-card flex w-full max-w-[316px] items-center justify-center gap-7 px-6 py-7">
      <div className="relative flex size-16 items-center justify-center rounded-full border border-border bg-background shadow-2xs">
        {isBad && (
          <span
            aria-hidden="true"
            className="vocab-measure-box pointer-events-none absolute size-6"
          />
        )}
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-2 left-1/2 border-l border-dashed transition-opacity duration-250",
            isBad ? "vocab-measure-border opacity-90" : "border-primary/30 opacity-60"
          )}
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
        <div className="text-[11px] leading-4 text-muted-foreground">
          {isBad
            ? "三角形左侧面积更重，视觉偏左"
            : "向右轻移补偿重心，肉眼更稳"}
        </div>
      </div>
    </div>
  )
}

export function GuidelineSpecimenCanvas({ id, mode }: SpecimenProps) {
  switch (id) {
    case "single-fact":
      return <SingleFactSpecimen mode={mode} />
    case "layout-over-copy":
      return <LayoutOverCopySpecimen mode={mode} />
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

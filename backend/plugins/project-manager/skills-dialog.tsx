import { forwardRef, useImperativeHandle, useState } from "react"
import {
  Copy,
  ExternalLink,
  Link2Off,
  MoreHorizontal,
  Plus,
  Search,
  Upload,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { DialogFooter } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { notifyToast } from "@/components/ui/notification-toast"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableCellText,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Choice,
  DataTablePagination,
  ProjectDialog,
  useRetainedValue,
} from "./panel-controls"
import { invoke, type ResourceDialogProps, type SkillSection } from "./service"

type LibrarySkill = {
  id: string
  slug: string
  name: string
  source: string
  version: number
}

type PendingConflict = {
  title: string
  libraryId: string
  location: string
  mode: string
  paths: string[]
}

const SKILL_STATE_META: Record<
  SkillSection["items"][number]["state"],
  {
    label: string
    dotClass: string
    group: "managed" | "local" | "issue"
    hint: string
  }
> = {
  sharedLink: {
    label: "共享链接",
    dotClass: "bg-emerald-500",
    group: "managed",
    hint: "软链到工作台共享源，上游更新自动同步",
  },
  source: {
    label: "共享源",
    dotClass: "bg-sky-500",
    group: "managed",
    hint: "当前目录已登记为工作台共享源",
  },
  local: {
    label: "独立目录",
    dotClass: "bg-zinc-400 dark:bg-zinc-500",
    group: "local",
    hint: "仅存在于本项目的独立 Skill 目录",
  },
  unknownLink: {
    label: "外部链接",
    dotClass: "bg-amber-500/80",
    group: "local",
    hint: "指向工作台之外的外部符号链接",
  },
  missingManifest: {
    label: "缺少 SKILL.md",
    dotClass: "bg-amber-500",
    group: "issue",
    hint: "目录中未找到有效的 SKILL.md 清单",
  },
  broken: {
    label: "断链",
    dotClass: "bg-destructive",
    group: "issue",
    hint: "符号链接目标已失效或被移除",
  },
  unreadable: {
    label: "无法读取",
    dotClass: "bg-destructive",
    group: "issue",
    hint: "读取 Skill 目录时遇到权限或路径异常",
  },
}

const LOCATIONS = [".agents/skills", ".claude/skills"] as const

function detectLocation(path: string): string {
  const hasClaude = path.includes(".claude")
  const hasAgents = path.includes(".agents")
  if (hasClaude && !hasAgents) return ".claude/skills"
  return ".agents/skills"
}

function locationTag(path: string): string {
  const hasClaude = path.includes(".claude")
  const hasAgents = path.includes(".agents")
  if (hasClaude && hasAgents) return ".agents · .claude"
  if (hasClaude) return ".claude/skills"
  return ".agents/skills"
}

type SkillFilter = "all" | "managed" | "local" | "issue"

const SKILL_FILTER_LABELS: Record<SkillFilter, string> = {
  all: "全部来源",
  managed: "共享托管",
  local: "本地 / 外部",
  issue: "异常",
}

export type SkillsPanelHandle = {
  openAdd: () => void
}

export const SkillsPanel = forwardRef<
  SkillsPanelHandle,
  ResourceDialogProps & {
    disabled: boolean
    data: SkillSection
    openPlugin?: (pluginId: string) => void
  }
>(function SkillsPanel(
  { projectId, pending, error, run, buildPreview, disabled, data, openPlugin },
  ref
) {
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<SkillFilter>("all")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [addOpen, setAddOpen] = useState(false)
  const [library, setLibrary] = useState<LibrarySkill[]>([])
  const [skillId, setSkillId] = useState("")
  const [location, setLocation] = useState<string>(LOCATIONS[0])
  const [installMode, setInstallMode] = useState<"link" | "copy">("link")
  const [conflict, setConflict] = useState<PendingConflict>()
  const [decisions, setDecisions] = useState<Record<string, string>>({})
  const displayConflict = useRetainedValue(conflict)

  async function openAddDialog() {
    await run(async () => {
      const rows = await invoke<LibrarySkill[]>("listSkills", { projectId })
      setLibrary(rows)
      setSkillId(rows[0]?.id ?? "")
      setInstallMode("link")
      setLocation(LOCATIONS[0])
      setAddOpen(true)
    })
  }

  useImperativeHandle(ref, () => ({
    openAdd: () => {
      void openAddDialog()
    },
  }))

  async function submitSkillChange(
    change: {
      libraryId: string
      location: string
      mode: string
      decisions: Record<string, string>
    },
    title: string
  ) {
    await run(async () => {
      const paths = await buildPreview({ kind: "skill.bind", ...change })
      if (paths.length > 0) {
        setAddOpen(false)
        setDecisions({})
        setConflict({
          title,
          libraryId: change.libraryId,
          location: change.location,
          mode: change.mode,
          paths,
        })
      } else {
        setAddOpen(false)
        setConflict(undefined)
        setDecisions({})
      }
    })
  }

  async function triggerRowAction(
    item: SkillSection["items"][number],
    mode: "source" | "takeover" | "detach" | "unlink" | "publish",
    actionLabel: string
  ) {
    await run(async () => {
      const rows = await invoke<LibrarySkill[]>("listSkills", { projectId })
      const matched = rows.find((r) => r.slug === item.name)
      let targetLibraryId = matched?.id ?? ""
      if (!targetLibraryId && mode === "source") {
        if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$/.test(item.name)) {
          throw new Error(
            `「${item.name}」不符合 Skill 标识符规范（仅支持小写字母、数字和连字符）。`
          )
        }
        targetLibraryId = "local--" + item.name
      }
      if (!targetLibraryId) {
        throw new Error(`Skill 工作台库中未找到「${item.name}」。`)
      }
      const itemLocation = detectLocation(item.path)
      const paths = await buildPreview({
        kind: "skill.bind",
        libraryId: targetLibraryId,
        location: itemLocation,
        mode,
        decisions: {},
      })
      if (paths.length > 0) {
        setDecisions({})
        setConflict({
          title: `${actionLabel} · ${item.name}`,
          libraryId: targetLibraryId,
          location: itemLocation,
          mode,
          paths,
        })
      }
    })
  }

  function copyPath(path: string) {
    void navigator.clipboard?.writeText(path).then(
      () => notifyToast("已复制路径", { tone: "success" }),
      () => notifyToast("复制失败", { tone: "error" })
    )
  }

  const normalizedQuery = query.trim().toLowerCase()
  const hasIssues = data.items.some(
    (item) => SKILL_STATE_META[item.state].group === "issue"
  )
  const filtered = data.items.filter((item) => {
    if (filter !== "all" && SKILL_STATE_META[item.state].group !== filter) {
      return false
    }
    if (!normalizedQuery) return true
    return (
      item.name.toLowerCase().includes(normalizedQuery) ||
      item.path.toLowerCase().includes(normalizedQuery)
    )
  })

  const selectedLibrary = library.find((s) => s.id === skillId)
  const allConflictsDecided =
    conflict != null && conflict.paths.every((path) => Boolean(decisions[path]))

  const filterOptions: SkillFilter[] = hasIssues
    ? ["all", "managed", "local", "issue"]
    : ["all", "managed", "local"]
  const effectiveFilter: SkillFilter =
    filter === "issue" && !hasIssues ? "all" : filter

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const pagedItems = filtered.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  )
  const isFiltered = Boolean(normalizedQuery) || effectiveFilter !== "all"
  const paginationSummary = isFiltered
    ? `筛选结果 ${filtered.length} / ${data.items.length} 项`
    : `共 ${filtered.length} 项`

  return (
    <div className="flex flex-col gap-3">
      {data.items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="筛选 Skills"
              placeholder="搜索 Skill 名称或路径"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(1)
              }}
              className="h-8 pl-8 text-xs"
            />
          </div>

          <Select
            value={effectiveFilter}
            onValueChange={(next) => {
              setFilter(next as SkillFilter)
              setPage(1)
            }}
          >
            <SelectTrigger
              aria-label="按来源筛选 Skills"
              className="w-[132px] text-xs"
            >
              <SelectValue>{SKILL_FILTER_LABELS[effectiveFilter]}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectGroup>
                {filterOptions.map((option) => (
                  <SelectItem key={option} value={option} className="text-xs">
                    {SKILL_FILTER_LABELS[option]}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      )}

      {data.error && (
        <Alert className="border-destructive/50 text-destructive">
          <AlertDescription>{data.error}</AlertDescription>
        </Alert>
      )}

      {data.items.length === 0 ? (
        !data.error && (
          <Empty className="rounded-xl border bg-card py-12">
            <EmptyHeader>
              <EmptyTitle>项目中未发现 Skills</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button
                className="h-8 text-xs"
                disabled={pending || disabled}
                onClick={() => void openAddDialog()}
              >
                <Plus data-icon="inline-start" />
                从库添加 Skill
              </Button>
            </EmptyContent>
          </Empty>
        )
      ) : filtered.length === 0 ? (
        <Empty className="rounded-xl border bg-card py-10">
          <EmptyHeader>
            <EmptyTitle>没有匹配的 Skill</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button
              variant="outline"
              className="h-8 text-xs"
              onClick={() => {
                setQuery("")
                setFilter("all")
                setPage(1)
              }}
            >
              重置筛选
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table className="min-w-[560px] table-fixed">
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pr-3 pl-4 text-xs text-muted-foreground">
                    名称
                  </TableHead>
                  <TableHead className="w-[148px] px-3 text-xs text-muted-foreground">
                    位置
                  </TableHead>
                  <TableHead className="w-[120px] px-3 text-xs text-muted-foreground">
                    状态
                  </TableHead>
                  <TableHead className="w-12 pr-3 pl-0">
                    <span className="sr-only">操作</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedItems.map((item) => {
                  const rowKey = item.name + ":" + item.path
                  const meta = SKILL_STATE_META[item.state]
                  const loc = locationTag(item.path)

                  return (
                    <TableRow key={rowKey}>
                      <TableCell className="h-12 pr-3 pl-4">
                        <TableCellText
                          text={item.name}
                          className="font-medium text-foreground"
                        />
                      </TableCell>
                      <TableCell className="h-12 px-3">
                        <TableCellText
                          text={loc}
                          tooltip={item.path.replace(/\n/g, " · ")}
                          className="font-mono text-xs text-muted-foreground"
                        />
                      </TableCell>
                      <TableCell className="h-12 px-3">
                        <div
                          title={meta.hint}
                          className="flex items-center gap-1.5 text-xs text-muted-foreground"
                        >
                          <span
                            aria-hidden="true"
                            className={`size-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                          />
                          <span className="truncate">{meta.label}</span>
                        </div>
                      </TableCell>
                      <TableCell className="h-12 pr-3 pl-0">
                        <div className="flex items-center justify-end">
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={pending || disabled}
                                  aria-label={`${item.name} 操作`}
                                >
                                  <MoreHorizontal />
                                </Button>
                              }
                            />
                            <DropdownMenuContent align="end">
                              <DropdownMenuGroup>
                                {item.state === "local" && (
                                  <>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void triggerRowAction(
                                          item,
                                          "source",
                                          "登记为共享源"
                                        )
                                      }
                                    >
                                      <Upload />
                                      登记为共享源
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void triggerRowAction(
                                          item,
                                          "takeover",
                                          "用库版本接管"
                                        )
                                      }
                                    >
                                      用库版本接管（保留备份）
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                  </>
                                )}
                                {item.state === "sharedLink" && (
                                  <>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void triggerRowAction(
                                          item,
                                          "detach",
                                          "转为独立副本"
                                        )
                                      }
                                    >
                                      转为独立副本
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onClick={() =>
                                        void triggerRowAction(
                                          item,
                                          "unlink",
                                          "解除本项目链接"
                                        )
                                      }
                                    >
                                      <Link2Off />
                                      解除本项目链接
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                  </>
                                )}
                                {item.state === "source" && (
                                  <>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void triggerRowAction(
                                          item,
                                          "publish",
                                          "发布工作台版本"
                                        )
                                      }
                                    >
                                      <Upload />
                                      发布工作台版本到共享源
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                  </>
                                )}
                                <DropdownMenuItem
                                  onClick={() => copyPath(item.path)}
                                >
                                  <Copy />
                                  复制路径
                                </DropdownMenuItem>
                                {openPlugin && (
                                  <DropdownMenuItem
                                    onClick={() =>
                                      openPlugin("skill-workbench")
                                    }
                                  >
                                    <ExternalLink />
                                    打开 Skill 工作台
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          <DataTablePagination
            summary={paginationSummary}
            page={currentPage}
            totalPages={totalPages}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            label="Skills 分页"
          />
        </div>
      )}

      {/* 添加 Skill 弹窗 */}
      <ProjectDialog
        open={addOpen}
        onOpenChange={(v) => {
          if (!v && !pending) setAddOpen(false)
        }}
        title="从库添加 Skill"
      >
        {library.length > 0 ? (
          <>
            <FieldGroup>
              <Field>
                <FieldLabel>Skill</FieldLabel>
                <Choice
                  label="选择 Skill"
                  value={skillId}
                  options={library.map((s) => ({
                    value: s.id,
                    label: s.version > 0 ? `${s.name} · v${s.version}` : s.name,
                  }))}
                  onChange={setSkillId}
                />
                {selectedLibrary?.source && (
                  <p className="font-mono text-[11px] break-all text-muted-foreground">
                    {selectedLibrary.source}
                  </p>
                )}
              </Field>
              <Field>
                <FieldLabel>安装方式</FieldLabel>
                <RadioGroup
                  value={installMode}
                  onValueChange={(v) =>
                    setInstallMode(v === "copy" ? "copy" : "link")
                  }
                  className="grid grid-cols-2 gap-2"
                >
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs hover:bg-muted/50 has-data-checked:border-primary/40 has-data-checked:bg-primary/5">
                    <RadioGroupItem value="link" />
                    <span>共享链接</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs hover:bg-muted/50 has-data-checked:border-primary/40 has-data-checked:bg-primary/5">
                    <RadioGroupItem value="copy" />
                    <span>独立副本</span>
                  </label>
                </RadioGroup>
              </Field>
              <Field>
                <FieldLabel>安装位置</FieldLabel>
                <Choice
                  label="安装位置"
                  value={location}
                  options={LOCATIONS.map((value) => ({ value, label: value }))}
                  onChange={setLocation}
                />
              </Field>
            </FieldGroup>
            {error && (
              <Alert className="border-destructive/50 text-destructive">
                <AlertDescription className="whitespace-pre-wrap">
                  {error}
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                className="text-xs"
                disabled={pending}
                onClick={() => setAddOpen(false)}
              >
                取消
              </Button>
              <Button
                className="text-xs"
                disabled={pending || !skillId}
                onClick={() =>
                  void submitSkillChange(
                    {
                      libraryId: skillId,
                      location,
                      mode: installMode,
                      decisions: {},
                    },
                    `添加 ${selectedLibrary?.name ?? "Skill"}`
                  )
                }
              >
                预览安装
              </Button>
            </DialogFooter>
          </>
        ) : (
          <Empty className="border py-8">
            <EmptyHeader>
              <EmptyTitle>Skill 库为空</EmptyTitle>
            </EmptyHeader>
            {openPlugin && (
              <EmptyContent>
                <Button
                  variant="outline"
                  className="h-8 text-xs"
                  onClick={() => {
                    setAddOpen(false)
                    openPlugin("skill-workbench")
                  }}
                >
                  <ExternalLink data-icon="inline-start" />
                  打开 Skill 工作台
                </Button>
              </EmptyContent>
            )}
          </Empty>
        )}
      </ProjectDialog>

      {/* 冲突处理弹窗 */}
      <ProjectDialog
        open={Boolean(conflict)}
        onOpenChange={(v) => {
          if (!v && !pending) setConflict(undefined)
        }}
        title={
          displayConflict ? `处理冲突 · ${displayConflict.title}` : "处理冲突"
        }
      >
        {displayConflict && (
          <>
            <FieldGroup>
              {displayConflict.paths.map((path) => (
                <Field key={path}>
                  <FieldLabel className="font-mono text-xs break-all">
                    {path}
                  </FieldLabel>
                  <Choice
                    label={path}
                    value={decisions[path] ?? ""}
                    placeholder="选择处理方式"
                    options={[
                      { value: "local", label: "保留本地" },
                      { value: "library", label: "采用工作台版本" },
                    ]}
                    onChange={(value) =>
                      setDecisions((prev) => ({ ...prev, [path]: value }))
                    }
                  />
                </Field>
              ))}
            </FieldGroup>
            {error && (
              <Alert className="border-destructive/50 text-destructive">
                <AlertDescription className="whitespace-pre-wrap">
                  {error}
                </AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                className="text-xs"
                disabled={pending}
                onClick={() => setConflict(undefined)}
              >
                取消
              </Button>
              <Button
                className="text-xs"
                disabled={pending || !allConflictsDecided}
                onClick={() =>
                  void submitSkillChange(
                    {
                      libraryId: displayConflict.libraryId,
                      location: displayConflict.location,
                      mode: displayConflict.mode,
                      decisions,
                    },
                    displayConflict.title
                  )
                }
              >
                重新预览
              </Button>
            </DialogFooter>
          </>
        )}
      </ProjectDialog>
    </div>
  )
})

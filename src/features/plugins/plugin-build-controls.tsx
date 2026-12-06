import { useCallback, useEffect, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type {
  PluginDescriptor,
  PluginDevelopmentPackage,
  RpcRequests,
} from "@/contracts/rpc.generated"
import { pluginWebGeneration } from "./plugin-web"
import {
  PluginWorkbenchDependencyPanel,
  useWorkbenchDependency,
} from "./plugin-workbench-link"

type BuildMode = "develop" | "install"
export type PluginBuildManagement = {
  repositories(
    action: "list" | "add" | "remove",
    directory?: string
  ): Promise<string[]>
  catalog(directory: string): Promise<PluginDevelopmentPackage[]>
  pick(): Promise<string | null>
  change(input: RpcRequests["pluginChangeBuild"]): Promise<PluginDescriptor>
  install(directory: string): Promise<PluginDescriptor>
}

export function pluginBuildInput(
  plugin: PluginDescriptor | undefined,
  action: Exclude<RpcRequests["pluginChangeBuild"]["action"], "attach">
) {
  if (!plugin) throw new Error("请先选择插件。")
  return {
    id: plugin.id,
    action,
    generation: plugin.generation,
    webGeneration: pluginWebGeneration(plugin),
  }
}

export function PluginBuildDialog({
  mode,
  target,
  plugins,
  service,
  onClose,
  onApplied,
}: {
  mode: BuildMode
  target?: PluginDescriptor
  plugins: PluginDescriptor[]
  service: PluginBuildManagement
  onClose(): void
  onApplied(plugin: PluginDescriptor): void
}) {
  const [directory, setDirectory] = useState("")
  const [dataDirectory, setDataDirectory] = useState("")
  const [packages, setPackages] = useState<PluginDevelopmentPackage[]>()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [repositories, setRepositories] = useState<string[]>([])
  const [completed, setCompleted] = useState<string[]>([])
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const needsWorkbench =
    mode === "develop" &&
    Boolean(
      packages?.some(
        (item) => item.workbenchModule && selectedIds.includes(item.id)
      )
    )
  const dependency = useWorkbenchDependency(needsWorkbench)
  const workbenchReady = Boolean(
    dependency.status?.developmentId
      ? dependency.status.developmentConnected
      : dependency.status?.installedBuildId
  )

  useEffect(() => {
    if (mode !== "develop") return
    let active = true
    service
      .repositories("list")
      .then((values) => {
        if (active) setRepositories(values)
      })
      .catch((failure) => {
        if (active) setError(String(failure))
      })
    return () => {
      active = false
    }
  }, [mode, service])

  const scanDirectory = useCallback(
    async (value: string) => {
      const trimmed = value.trim()
      if (!trimmed || mode !== "develop") return
      setScanning(true)
      setError("")
      try {
        const found = await service.catalog(trimmed)
        const choices = target
          ? found.filter(
              (item) =>
                item.id === (target.stableId || target.id) ||
                item.directory === target.source
            )
          : found
        if (!choices.length) {
          setPackages(undefined)
          setSelectedIds([])
          setError("此目录未找到匹配的插件包。")
          return
        }
        setPackages(choices)
        setSelectedIds(choices.length === 1 ? [choices[0].id] : [])
      } catch (failure) {
        setPackages(undefined)
        setSelectedIds([])
        setError(
          failure instanceof Error
            ? failure.message
            : "无法读取此目录中的插件包。"
        )
      } finally {
        setScanning(false)
      }
    },
    [mode, service, target]
  )

  const updateDirectory = (value: string, autoScan = false) => {
    setDirectory(value)
    setPackages(undefined)
    setSelectedIds([])
    setCompleted([])
    setError("")
    if (autoScan && value.trim()) void scanDirectory(value)
  }

  const choosePath = async (apply: (path: string) => void) => {
    setBusy(true)
    setError("")
    try {
      const value = await service.pick()
      if (value) apply(value)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "目录选择未完成。")
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    setBusy(true)
    setError("")
    try {
      if (mode === "install") {
        onApplied(await service.install(directory.trim()))
        return
      }
      if (!packages) {
        await scanDirectory(directory)
        return
      }
      if (needsWorkbench && !workbenchReady) return
      const trimmed = directory.trim()
      setRepositories(await service.repositories("add", trimmed))
      let last: PluginDescriptor | undefined
      const failures: string[] = []
      const succeeded: string[] = []
      const useCustomData = selectedIds.length === 1 && dataDirectory.trim()
      for (const selected of packages.filter((item) =>
        selectedIds.includes(item.id)
      )) {
        const plugin = target
          ? (plugins.find((item) => item.id === target.id) ?? target)
          : plugins.find(
              (item) =>
                item.id === selected.id ||
                item.stableId === selected.id ||
                item.source === selected.directory
            )
        try {
          last = await service.change({
            id: plugin?.id ?? selected.id,
            action: "attach",
            directory: trimmed,
            ...(useCustomData ? { dataDirectory: dataDirectory.trim() } : {}),
            generation: plugin?.generation ?? 0,
            webGeneration: plugin ? pluginWebGeneration(plugin) : 0,
          })
          succeeded.push(selected.id)
        } catch (failure) {
          failures.push(
            `${selected.name}：${failure instanceof Error ? failure.message : String(failure)}`
          )
        }
      }
      setCompleted((previous) => [...previous, ...succeeded])
      setSelectedIds((previous) =>
        previous.filter((id) => !succeeded.includes(id))
      )
      if (failures.length) setError(failures.join("；"))
      else if (last) onApplied(last)
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "插件操作未完成，请核对目录后重试。"
      )
    } finally {
      setBusy(false)
    }
  }

  const title = mode === "develop" ? "关联开发目录" : "安装本机产物"
  const pending = busy || scanning

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {target?.name ||
              (mode === "develop"
                ? "选择本机插件包或多包仓库，选定后自动扫描可用插件。"
                : "选择已完成构建的本机插件产物目录。")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <FieldGroup>
            {mode === "develop" && repositories.length > 0 && (
              <Field>
                <FieldLabel htmlFor="moon-build-repository">
                  最近使用仓库
                </FieldLabel>
                <div className="flex items-center gap-2">
                  <Select
                    value={repositories.includes(directory) ? directory : ""}
                    onValueChange={(value) => {
                      if (value) updateDirectory(value, true)
                    }}
                    disabled={pending}
                  >
                    <SelectTrigger
                      id="moon-build-repository"
                      className="min-w-0 flex-1"
                    >
                      <SelectValue placeholder="从历史仓库快速选择" />
                    </SelectTrigger>
                    <SelectContent>
                      {repositories.map((path) => (
                        <SelectItem key={path} value={path}>
                          {path}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {repositories.includes(directory) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={async () => {
                        setBusy(true)
                        try {
                          setRepositories(
                            await service.repositories("remove", directory)
                          )
                          updateDirectory("")
                        } catch (failure) {
                          setError(
                            failure instanceof Error
                              ? failure.message
                              : String(failure)
                          )
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      移除
                    </Button>
                  )}
                </div>
              </Field>
            )}

            <Field>
              <FieldLabel htmlFor="moon-build-directory">目录路径</FieldLabel>
              <div className="flex gap-2">
                <Input
                  id="moon-build-directory"
                  className="min-w-0 flex-1"
                  placeholder="选择或输入本地绝对路径"
                  value={directory}
                  disabled={pending}
                  onChange={(event) => updateDirectory(event.target.value)}
                  onBlur={() => {
                    if (mode === "develop" && directory.trim() && !packages)
                      void scanDirectory(directory)
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    void choosePath((path) =>
                      updateDirectory(path, mode === "develop")
                    )
                  }
                >
                  浏览
                </Button>
              </div>
            </Field>

            {mode === "develop" && packages && packages.length > 0 && (
              <Field>
                <div className="flex items-center justify-between">
                  <FieldLabel>选择要关联的插件（{packages.length}）</FieldLabel>
                  {packages.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      disabled={pending}
                      onClick={() => {
                        const available = packages
                          .filter((item) => !completed.includes(item.id))
                          .map((item) => item.id)
                        setSelectedIds(
                          selectedIds.length === available.length
                            ? []
                            : available
                        )
                      }}
                    >
                      {selectedIds.length ===
                      packages.filter((item) => !completed.includes(item.id))
                        .length
                        ? "取消全选"
                        : "全选"}
                    </Button>
                  )}
                </div>
                <div className="max-h-52 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                  {packages.map((item) => {
                    const isDone = completed.includes(item.id)
                    const checked = selectedIds.includes(item.id) || isDone
                    return (
                      <label
                        key={item.id}
                        className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-accent/35"
                      >
                        <Checkbox
                          disabled={pending || isDone}
                          checked={checked}
                          onCheckedChange={(value) =>
                            setSelectedIds(
                              value === true
                                ? [...selectedIds, item.id]
                                : selectedIds.filter((id) => id !== item.id)
                            )
                          }
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {item.name}
                          {item.workbenchModule && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              需要共享工作台
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {item.id}
                        </span>
                        {isDone && (
                          <Badge
                            variant="secondary"
                            className="text-xs font-normal"
                          >
                            已关联
                          </Badge>
                        )}
                      </label>
                    )
                  })}
                </div>
              </Field>
            )}

            {needsWorkbench && (
              <PluginWorkbenchDependencyPanel
                dependency={dependency}
                disabled={pending}
              />
            )}

            {mode === "develop" && packages && selectedIds.length === 1 && (
              <Field>
                <FieldLabel htmlFor="moon-development-data">
                  独立数据目录（可选）
                </FieldLabel>
                <div className="flex gap-2">
                  <Input
                    id="moon-development-data"
                    className="min-w-0 flex-1"
                    placeholder="留空沿用现有数据目录"
                    value={dataDirectory}
                    disabled={pending}
                    onChange={(event) => setDataDirectory(event.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void choosePath(setDataDirectory)}
                  >
                    浏览
                  </Button>
                </div>
                <FieldDescription>
                  {needsWorkbench
                    ? "此目录用于插件自身的数据。共享工作台仍使用当前 Moon 数据集。"
                    : "指定隔离目录可避免调试写入污染正式数据。"}
                </FieldDescription>
              </Field>
            )}
          </FieldGroup>

          {error && (
            <Alert>
              <AlertTitle>操作未完成</AlertTitle>
              <AlertDescription className="break-words">
                {error}
              </AlertDescription>
            </Alert>
          )}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={
                pending ||
                !directory.trim() ||
                (needsWorkbench && !workbenchReady) ||
                (mode === "develop" && !!packages && !selectedIds.length)
              }
            >
              {scanning
                ? "扫描插件包…"
                : busy
                  ? "处理中…"
                  : mode === "develop" && !packages
                    ? "扫描目录"
                    : title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

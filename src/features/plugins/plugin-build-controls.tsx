import { useEffect, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import type {
  PluginDescriptor,
  PluginDevelopmentPackage,
  RpcRequests,
} from "@/contracts/rpc.generated"
import { pluginWebGeneration } from "./plugin-web"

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
  action: "detach" | "reload" | "rollback" | "cancel"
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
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
  const changeDirectory = (value: string) => {
    setDirectory(value)
    setPackages(undefined)
    setSelectedIds([])
    setCompleted([])
  }
  const submit = async () => {
    setBusy(true)
    setError("")
    try {
      if (mode === "install") {
        onApplied(await service.install(directory.trim()))
      } else if (!packages) {
        const found = await service.catalog(directory.trim())
        const choices = target
          ? found.filter(
              (item) =>
                item.id === (target.stableId || target.id) ||
                item.directory === target.source
            )
          : found
        if (!choices.length) throw new Error("此仓库未声明所选插件。")
        setRepositories(await service.repositories("add", directory.trim()))
        setPackages(choices)
        setSelectedIds(choices.length === 1 ? [choices[0].id] : [])
      } else {
        if (selectedIds.length > 1 && dataDirectory.trim())
          throw new Error("多个插件需使用各自的数据目录，请留空或逐个指定。")
        let last: PluginDescriptor | undefined
        const failures: string[] = []
        const succeeded: string[] = []
        for (const selected of packages.filter((item) =>
          selectedIds.includes(item.id)
        )) {
          const plugin =
            target ??
            plugins.find(
              (item) =>
                item.id === selected.id ||
                item.stableId === selected.id ||
                item.source === selected.directory
            )
          try {
            last = await service.change({
              id: plugin?.id ?? selected.id,
              action: "attach",
              directory: directory.trim(),
              ...(dataDirectory.trim()
                ? { dataDirectory: dataDirectory.trim() }
                : {}),
              generation: plugin?.generation ?? 0,
              webGeneration: plugin ? pluginWebGeneration(plugin) : 0,
            })
            succeeded.push(selected.id)
          } catch (failure) {
            failures.push(
              selected.name +
                "：" +
                (failure instanceof Error ? failure.message : String(failure))
            )
          }
        }
        setCompleted((previous) => [...previous, ...succeeded])
        setSelectedIds((previous) =>
          previous.filter((id) => !succeeded.includes(id))
        )
        if (failures.length) setError(failures.join("；"))
        else if (last) onApplied(last)
      }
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
  const title = mode === "develop" ? "关联开发目录" : "安装插件产物"
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {target?.name ||
              (mode === "develop"
                ? "选择本机插件包或多包仓库。"
                : "选择已完成构建的本机插件目录。")}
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
            <Field>
              <FieldLabel htmlFor="moon-build-directory">目录路径</FieldLabel>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="moon-build-directory"
                  className="min-w-36 flex-1"
                  value={directory}
                  disabled={busy}
                  onChange={(event) => changeDirectory(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void choosePath(changeDirectory)}
                >
                  选择目录
                </Button>
              </div>
            </Field>
            {mode === "develop" && repositories.length > 0 && (
              <Field>
                <FieldLabel htmlFor="moon-build-repository">
                  已关联仓库
                </FieldLabel>
                <div className="flex flex-wrap gap-2">
                  <select
                    id="moon-build-repository"
                    disabled={busy}
                    className="min-w-0 flex-1 rounded-md border bg-background p-2 text-sm"
                    value={repositories.includes(directory) ? directory : ""}
                    onChange={(event) => changeDirectory(event.target.value)}
                  >
                    <option value="">选择仓库</option>
                    {repositories.map((path) => (
                      <option key={path}>{path}</option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !repositories.includes(directory)}
                    onClick={async () => {
                      setBusy(true)
                      try {
                        setRepositories(
                          await service.repositories("remove", directory)
                        )
                        changeDirectory("")
                        setError("")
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
                    移除来源
                  </Button>
                </div>
              </Field>
            )}
            {packages && (
              <fieldset className="max-h-56 overflow-y-auto">
                <legend>选择开发插件</legend>
                {packages.map((item) => (
                  <label key={item.id} className="flex items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      disabled={busy || completed.includes(item.id)}
                      checked={
                        selectedIds.includes(item.id) ||
                        completed.includes(item.id)
                      }
                      onChange={(event) =>
                        setSelectedIds(
                          event.target.checked
                            ? [...selectedIds, item.id]
                            : selectedIds.filter((id) => id !== item.id)
                        )
                      }
                    />
                    {item.name}（{item.id}）
                    {completed.includes(item.id) && " · 已关联"}
                  </label>
                ))}
              </fieldset>
            )}
            {mode === "develop" && (
              <Field>
                <FieldLabel htmlFor="moon-development-data">
                  独立数据目录（可选）
                </FieldLabel>
                <div className="flex flex-wrap gap-2">
                  <Input
                    id="moon-development-data"
                    className="min-w-36 flex-1"
                    value={dataDirectory}
                    disabled={busy}
                    onChange={(event) => setDataDirectory(event.target.value)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void choosePath(setDataDirectory)}
                  >
                    选择数据目录
                  </Button>
                </div>
                <FieldDescription>
                  留空时沿用插件现有数据目录。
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
          <Button
            type="submit"
            disabled={
              busy || !directory.trim() || (!!packages && !selectedIds.length)
            }
          >
            {busy
              ? "处理中…"
              : mode === "develop" && !packages
                ? "读取插件包"
                : title}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

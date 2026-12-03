import { useState } from "react"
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
  const [packageDirectory, setPackageDirectory] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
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
    setPackageDirectory("")
  }
  const submit = async () => {
    setBusy(true)
    setError("")
    try {
      if (mode === "install") {
        onApplied(await service.install(directory.trim()))
      } else if (!packages) {
        const found = await service.catalog(directory.trim())
        setPackages(found)
        setPackageDirectory(
          found.find((item) => item.id === target?.id)?.directory ??
            (found.length === 1 ? found[0].directory : "")
        )
      } else {
        const selected = packages.find(
          (item) => item.directory === packageDirectory
        )
        if (!selected) return
        const plugin =
          target ??
          plugins.find(
            (item) =>
              item.id === selected.id ||
              item.stableId === selected.id ||
              item.webPluginId === selected.id ||
              item.source === selected.directory
          )
        onApplied(
          await service.change({
            id: plugin?.id ?? selected.id,
            action: "attach",
            directory: selected.directory,
            ...(dataDirectory.trim()
              ? { dataDirectory: dataDirectory.trim() }
              : {}),
            generation: plugin?.generation ?? 0,
            webGeneration: plugin ? pluginWebGeneration(plugin) : 0,
          })
        )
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
            {packages && (
              <Field>
                <FieldLabel htmlFor="moon-build-package">插件包</FieldLabel>
                <select
                  id="moon-build-package"
                  className="min-w-0 rounded-md border bg-background p-2 text-sm"
                  disabled={busy}
                  value={packageDirectory}
                  onChange={(event) => setPackageDirectory(event.target.value)}
                >
                  <option value="" disabled>
                    选择插件包
                  </option>
                  {packages.map((item) => (
                    <option key={item.directory} value={item.directory}>
                      {item.name}（{item.id}）
                    </option>
                  ))}
                </select>
              </Field>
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
              busy || !directory.trim() || (!!packages && !packageDirectory)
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

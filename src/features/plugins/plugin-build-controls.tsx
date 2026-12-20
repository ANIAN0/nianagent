import { notifyToast } from "@/components/ui/notification-toast"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { feedbackFromError } from "@/lib/operation-issue"
import type {
  PluginDescriptor,
  PluginDevelopmentPackage,
  RpcRequests,
} from "@/contracts/rpc.generated"
import { pluginWebGeneration } from "./plugin-web"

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

export function DirectoryField({
  label,
  value,
  onChange,
  disabled,
  service,
}: {
  label: string
  value: string
  onChange: (directory: string) => void
  disabled: boolean
  service: PluginBuildManagement
}) {
  const id = useId()
  const [picking, setPicking] = useState(false)
  async function browse() {
    setPicking(true)
    try {
      const path = await service.pick()
      if (path) onChange(path)
    } catch (failure) {
      notifyToast(feedbackFromError(failure).message, { tone: "error" })
    } finally {
      setPicking(false)
    }
  }
  return (
    <Field className="min-w-0 flex-1">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex min-w-0 gap-2">
        <Input
          id={id}
          variant="compact"
          className="min-w-0 flex-1"
          value={value}
          placeholder="选择或输入本地绝对路径"
          disabled={disabled || picking}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || picking}
          onClick={() => void browse()}
        >
          浏览
        </Button>
      </div>
    </Field>
  )
}

export function PluginBuildForm({
  service,
  ...props
}: {
  service: PluginBuildManagement
} & (
  | { mode: "develop"; onRepositoriesChanged: () => void }
  | { mode: "install"; onApplied: (p: PluginDescriptor) => void }
)) {
  const [directory, setDirectory] = useState("")
  const [busy, setBusy] = useState(false)
  async function submit() {
    if (busy || !directory.trim()) return
    setBusy(true)
    try {
      if (props.mode === "install")
        props.onApplied(await service.install(directory.trim()))
      else {
        await service.repositories("add", directory.trim())
        props.onRepositoriesChanged()
      }
      setDirectory("")
    } catch (failure) {
      notifyToast(feedbackFromError(failure).message, { tone: "error" })
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <DirectoryField
          service={service}
          disabled={busy}
          label={props.mode === "develop" ? "插件仓库目录" : "本机产物目录"}
          value={directory}
          onChange={setDirectory}
        />
        <Button size="sm" type="submit" disabled={busy || !directory.trim()}>
          {busy
            ? "处理中…"
            : props.mode === "develop"
              ? "添加仓库"
              : "安装产物"}
        </Button>
      </div>
    </form>
  )
}

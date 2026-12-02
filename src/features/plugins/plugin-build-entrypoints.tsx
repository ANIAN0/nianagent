import { useEffect, useRef, useState } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { rpcCall } from "@/lib/rpc/client"
import type {
  PluginCliReceipt,
  PluginDescriptor,
} from "@/contracts/rpc.generated"
import { pluginWebGeneration } from "./plugin-web"

const outcomes = {
  completed: "已完成",
  failed: "执行失败",
  cancelled: "已取消",
  unknown: "结果未知",
  running: "仍在执行",
}

export function PluginBuildEntrypoints({
  plugin,
}: {
  plugin: PluginDescriptor
}) {
  const commands = plugin.cliCommands ?? []
  const [command, setCommand] = useState("")
  const [receipt, setReceipt] = useState<PluginCliReceipt>()
  const [callId, setCallId] = useState("")
  const [busy, setBusy] = useState(false)
  const [runningCli, setRunningCli] = useState(false)
  const [error, setError] = useState("")
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const expectation = {
    id: plugin.id,
    generation: plugin.generation,
    webGeneration: pluginWebGeneration(plugin),
  }
  const selected = commands.includes(command) ? command : commands[0]
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError("")
    try {
      await action()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "操作未完成。")
    } finally {
      setBusy(false)
    }
  }
  if (
    plugin.state !== "active" ||
    (!plugin.staticService && commands.length === 0)
  )
    return null
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4"
      aria-label="插件入口"
    >
      {plugin.staticService && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const { url } = await rpcCall("pluginOpenStatic", expectation)
              if (isTauri()) await invoke("open_local_url", { url })
              else window.open(url, "_blank", "noopener,noreferrer")
            })
          }
        >
          打开静态站点
        </Button>
      )}
      {commands.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <Field className="w-auto min-w-32">
            <FieldLabel htmlFor="moon-cli-command">运行命令</FieldLabel>
            <select
              id="moon-cli-command"
              className="rounded-md border bg-background p-2 text-sm"
              value={selected}
              disabled={busy}
              onChange={(event) => setCommand(event.target.value)}
            >
              {commands.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </Field>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const id = crypto.randomUUID()
                const controller = new AbortController()
                abort.current = controller
                setRunningCli(true)
                setCallId(id)
                setReceipt(undefined)
                try {
                  setReceipt(
                    await rpcCall(
                      "pluginRunCli",
                      {
                        ...expectation,
                        command: selected,
                        args: [],
                        callId: id,
                      },
                      controller.signal
                    )
                  )
                } finally {
                  abort.current = null
                  setRunningCli(false)
                }
              })
            }
          >
            {runningCli ? "执行中…" : "运行"}
          </Button>
          {runningCli && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => abort.current?.abort()}
            >
              取消
            </Button>
          )}
          {callId && !busy && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void run(async () => {
                  setReceipt(await rpcCall("pluginCliStatus", { callId }))
                })
              }
            >
              核对结果
            </Button>
          )}
        </div>
      )}
      {error && (
        <Alert>
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="break-words">{error}</AlertDescription>
        </Alert>
      )}
      {callId && (
        <p className="text-xs break-all text-muted-foreground">
          {receipt
            ? `${outcomes[receipt.outcome]} · ${receipt.buildId} · `
            : "调用 ID "}
          {callId}
        </p>
      )}
      {receipt?.message && (
        <p className="text-sm break-words whitespace-pre-wrap">
          {receipt.message}
        </p>
      )}
      {(receipt?.stdout || receipt?.stderr) && (
        <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs break-words whitespace-pre-wrap">
          {[receipt.stdout, receipt.stderr].filter(Boolean).join("\n")}
        </pre>
      )}
    </section>
  )
}

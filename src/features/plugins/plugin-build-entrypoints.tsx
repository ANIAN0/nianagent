import { useEffect, useRef, useState } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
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

function parseCliArguments(input: string) {
  const args: string[] = []
  let quote: "'" | '"' | undefined
  let value = ""
  let started = false
  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    const next = input[index + 1]
    if (!quote && /\s/.test(char)) {
      if (started) args.push(value)
      value = ""
      started = false
      continue
    }
    started = true
    if (
      char === "\\" &&
      next &&
      ((quote === '"' && next === '"') ||
        (!quote && (next === '"' || next === "'" || /\s/.test(next))))
    ) {
      value += next
      index++
    } else if (!quote && (char === "'" || char === '"')) quote = char
    else if (char === quote) quote = undefined
    else value += char
  }
  if (quote) throw new Error("参数中的引号尚未闭合。")
  if (started) args.push(value)
  return args
}

export function PluginBuildEntrypoints({
  plugin,
}: {
  plugin: PluginDescriptor
}) {
  const commands = plugin.cliCommands ?? []
  const [command, setCommand] = useState("")
  const [argsInput, setArgsInput] = useState("")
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
    <div className="flex min-w-0 flex-col gap-3" aria-label="插件调试入口">
      <Separator />
      {plugin.staticService && (
        <Button
          type="button"
          variant="outline"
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
          <Field className="w-auto min-w-36">
            <FieldLabel htmlFor="moon-cli-command">命令</FieldLabel>
            <Select
              value={selected}
              onValueChange={(value) => {
                if (value) setCommand(value)
              }}
              disabled={busy}
            >
              <SelectTrigger id="moon-cli-command">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {commands.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field className="min-w-40 flex-1">
            <FieldLabel htmlFor="moon-cli-args">参数（可选）</FieldLabel>
            <Input
              id="moon-cli-args"
              variant="compact"
              placeholder={'例如 --name "项目 A"'}
              value={argsInput}
              disabled={busy}
              onChange={(event) => setArgsInput(event.target.value)}
            />
          </Field>
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const parsedArgs = parseCliArguments(argsInput)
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
                        args: parsedArgs,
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
            {runningCli && <Spinner data-icon="inline-start" />}
            {runningCli ? "执行中…" : "运行"}
          </Button>
          {runningCli && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => abort.current?.abort()}
            >
              取消
            </Button>
          )}
          {callId && !busy && (
            <Button
              type="button"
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
    </div>
  )
}

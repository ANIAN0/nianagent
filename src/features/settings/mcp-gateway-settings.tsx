import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  Copy,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { FieldError } from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { notifyToast } from "@/components/ui/notification-toast"
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@/components/ui/empty"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { rpcCall } from "@/lib/rpc/client"
import type {
  McpServiceClient,
  McpServiceStatus,
  RegisteredCredential,
  RegistrationResult,
  SharedToolDescriptor,
} from "./mcp-gateway-types"

const service: McpServiceClient = {
  read: (signal) => rpcCall("mcpGatewayStatus", {}, signal),
  setEnabled: (input, signal) => rpcCall("mcpGatewaySetEnabled", input, signal),
  save: (input, signal) => rpcCall("mcpGatewaySave", input, signal),
  reveal: (input, signal) => rpcCall("mcpGatewayReveal", input, signal),
  register: (input, signal) => rpcCall("mcpGatewayRegister", input, signal),
  rotate: (input, signal) => rpcCall("mcpGatewayRotate", input, signal),
  revoke: (input, signal) => rpcCall("mcpGatewayRevoke", input, signal),
  credentials: (signal) => rpcCall("mcpGatewayCredentials", {}, signal),
}

export const clientConfiguration = (
  url: string,
  token = "${MOON_MCP_TOKEN}"
) => ({
  codex: `[mcp_servers.moon]\nurl = "${url}"\n${
    token === "${MOON_MCP_TOKEN}"
      ? 'bearer_token_env_var = "MOON_MCP_TOKEN"'
      : `http_headers = { Authorization = "Bearer ${token}" }`
  }\n# 如客户端不支持工具搜索，请移除下一行\nomit_tools_from = ["direct"]`,
  antigravity: JSON.stringify(
    {
      mcpServers: {
        moon: {
          serverUrl: url,
          headers: {
            Authorization: `Bearer ${token === "${MOON_MCP_TOKEN}" ? "YOUR_API_TOKEN" : token}`,
          },
        },
      },
    },
    null,
    2
  ),
  claudeCode: JSON.stringify(
    {
      mcpServers: {
        moon: {
          type: "http",
          url,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  ),
  cursor: JSON.stringify(
    {
      mcpServers: {
        moon: {
          url,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  ),
  dsh: `- id: mcp-moon\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: moon\n    transport: streamable-http\n    url: ${url}\n    headers:\n      Authorization: !!js '\`Bearer \${process.env.MOON_MCP_TOKEN}\`'`,
})

type ClientPresetKey = keyof ReturnType<typeof clientConfiguration>

const CLIENT_PRESETS: Array<{ key: ClientPresetKey; label: string }> = [
  { key: "codex", label: "Codex (config.toml)" },
  { key: "antigravity", label: "Antigravity (mcp_config.json)" },
  { key: "claudeCode", label: "Claude Code (.mcp.json)" },
  { key: "cursor", label: "Cursor (mcp.json)" },
  { key: "dsh", label: "DSH (cordis.yml)" },
]

function ClientPresetSelect({
  value,
  onChange,
}: {
  value: ClientPresetKey
  onChange: (value: ClientPresetKey) => void
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const preset = CLIENT_PRESETS.find(({ key }) => key === next)
        if (preset) onChange(preset.key)
      }}
    >
      <SelectTrigger
        aria-label="客户端配置格式"
        className="min-w-0 flex-1 text-xs"
      >
        <SelectValue>
          {CLIENT_PRESETS.find(({ key }) => key === value)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {CLIENT_PRESETS.map(({ key, label }) => (
            <SelectItem key={key} value={key} className="text-xs">
              {label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

const shortToolName = (tool: SharedToolDescriptor) => {
  const prefix = `${tool.plugin}__`
  return tool.name.startsWith(prefix)
    ? tool.name.slice(prefix.length)
    : tool.name
}

type SchemaParameter = {
  name: string
  type: string
  required: boolean
  description: string
}

const formatSchemaType = (schema: Record<string, unknown>): string => {
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return `enum(${schema.enum.map(String).join(" | ")})`
  }
  const rawType = schema.type
  if (rawType === "array") {
    const items = schema.items
    if (items && typeof items === "object" && !Array.isArray(items)) {
      const itemType = formatSchemaType(items as Record<string, unknown>)
      return `${itemType}[]`
    }
    return "array"
  }
  if (Array.isArray(rawType)) return rawType.map(String).join(" | ")
  if (typeof rawType === "string") return rawType
  return "any"
}

const extractParameters = (
  inputSchema: Record<string, unknown> | undefined
): SchemaParameter[] => {
  if (!inputSchema || typeof inputSchema !== "object") return []
  const props = inputSchema.properties
  if (!props || typeof props !== "object" || Array.isArray(props)) return []
  const requiredSet = new Set(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter(
          (item): item is string => typeof item === "string"
        )
      : []
  )
  return Object.entries(props as Record<string, unknown>)
    .map(([name, raw]) => {
      const def =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {}
      const descParts: string[] = []
      if (typeof def.description === "string" && def.description.trim()) {
        descParts.push(def.description.trim())
      }
      if (typeof def.minimum === "number" || typeof def.maximum === "number") {
        const min = typeof def.minimum === "number" ? def.minimum : ""
        const max = typeof def.maximum === "number" ? def.maximum : ""
        descParts.push(`范围 ${min}..${max}`)
      }
      return {
        name,
        type: formatSchemaType(def),
        required: requiredSet.has(name),
        description: descParts.join(" · "),
      }
    })
    .sort((left, right) => Number(right.required) - Number(left.required))
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : "MCP 操作未确认，请重新读取。"

type StatusFilter = "all" | "enabled" | "disabled"

export function Page({
  service: source = service,
}: {
  service?: McpServiceClient
}) {
  const [value, setValue] = useState<McpServiceStatus>()
  const [portDraft, setPortDraft] = useState<string | null>(null)
  const port = portDraft ?? String(value?.port ?? "")
  const [selected, setSelected] = useState<string[]>([])
  const [credentialsList, setCredentialsList] = useState<
    RegisteredCredential[]
  >([])
  const [newAgentName, setNewAgentName] = useState("")
  const [registrationError, setRegistrationError] = useState("")
  const [issued, setIssued] = useState<RegistrationResult | null>(null)
  const [issuedPreset, setIssuedPreset] = useState<ClientPresetKey>("codex")
  const [clientPreset, setClientPreset] = useState<ClientPresetKey>("codex")
  const [showRevoked, setShowRevoked] = useState(false)
  const [error, setError] = useState("")
  const [copiedKey, setCopiedKey] = useState("")
  const [pending, setPending] = useState(false)
  const [query, setQuery] = useState("")
  const [pluginFilter, setPluginFilter] = useState("all")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [inspectTool, setInspectTool] = useState<SharedToolDescriptor | null>(
    null
  )
  const lifetime = useRef<AbortController | null>(null)
  const busy = useRef(false)
  const [pluginNames, setPluginNames] = useState<Record<string, string>>({})
  const pluginLabel = useCallback(
    (pluginId: string) => pluginNames[pluginId] || pluginId,
    [pluginNames]
  )

  const flashNotice = useCallback((text: string) => {
    notifyToast(text, { tone: "success" })
  }, [])

  const loadCredentials = async (signal: AbortSignal) => {
    const result = await source.credentials(signal)
    if (signal.aborted) return
    setCredentialsList(result.credentials)
    setIssued((current) =>
      current &&
      result.credentials.some(
        (item) => item.credentialId === current.credentialId && item.valid
      )
        ? current
        : null
    )
    return result.credentials
  }

  const apply = (next: McpServiceStatus) => {
    setValue(next)
    setSelected(next.selected)
  }

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    void source
      .read(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) apply(next)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err))
      })
    void source
      .credentials(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setCredentialsList(result.credentials)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err))
      })
    void rpcCall("pluginList", {}, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setPluginNames(
          Object.fromEntries(
            result.plugins.map((plugin) => [plugin.id, plugin.name])
          )
        )
      })
      .catch(() => {})
    return () => {
      controller.abort()
      lifetime.current = null
    }
  }, [source])

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    const controller = lifetime.current
    if (!controller || controller.signal.aborted || busy.current) return
    busy.current = true
    setPending(true)
    setError("")
    try {
      await action(controller.signal)
    } catch (err) {
      if (!controller.signal.aborted) setError(message(err))
    } finally {
      busy.current = false
      if (!controller.signal.aborted) setPending(false)
    }
  }

  const registerAgent = () => {
    const displayName = newAgentName.trim()
    if (!displayName || pending) return
    void run(async (signal) => {
      setRegistrationError("")
      let result: RegistrationResult
      try {
        result = await source.register({ displayName }, signal)
      } catch (err) {
        if (!signal.aborted) setRegistrationError(message(err))
        return
      }
      if (signal.aborted) return
      setIssued(result)
      setNewAgentName("")
      await loadCredentials(signal)
    })
  }

  const revokeAgentCredential = ({
    actorId,
    credentialId,
  }: RegisteredCredential) =>
    void run(async (signal) => {
      const next = await source.revoke({ credentialId }, signal)
      if (signal.aborted) return
      apply(next)
      setIssued((current) =>
        current?.credentialId === credentialId ? null : current
      )
      const credentials = await loadCredentials(signal)
      if (!credentials) return
      if (credentials.some((item) => item.actorId === actorId && item.valid)) {
        notifyToast("该 Agent 仍有有效凭据，请核对最新列表", {
          tone: "warning",
        })
      } else {
        flashNotice("凭据已撤销，对应连接已关闭")
      }
    })

  const refreshStatus = () =>
    void run(async (signal) => {
      const next = await source.read(signal)
      if (signal.aborted) return
      apply(next)
      await loadCredentials(signal)
      if (!signal.aborted) flashNotice("状态已刷新")
    })

  const copy = async (text: string, key: string, signal: AbortSignal) => {
    await navigator.clipboard.writeText(text)
    if (!signal.aborted) {
      setCopiedKey(key)
      flashNotice("已复制到剪贴板")
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? "" : current))
      }, 1600)
    }
  }

  const accessCredential = (
    {
      actorId,
      credentialId,
    }: Pick<RegisteredCredential, "actorId" | "credentialId">,
    action: "view" | "token" | "config"
  ) =>
    void run(async (signal) => {
      let current: RegistrationResult
      try {
        current = await source.reveal({ actorId, credentialId }, signal)
      } catch (err) {
        if (!signal.aborted) {
          setIssued(null)
          await loadCredentials(signal).catch(() => {})
        }
        throw err
      }
      if (signal.aborted || !value) return
      if (action === "view") {
        setCopiedKey("")
        setIssued(current)
        return
      }
      if (action === "config") {
        await copy(
          clientConfiguration(value.url, current.token)[issuedPreset],
          "config-" + credentialId + "-" + issuedPreset,
          signal
        )
      } else {
        await copy(current.token, "token-" + credentialId, signal)
      }
    })

  const saveSelection = (nextSelected: string[], feedback: string) => {
    if (!value || busy.current) return
    const previousSelected = value.selected
    setSelected(nextSelected)
    void run(async (signal) => {
      try {
        const next = await source.save(
          {
            revision: value.revision,
            port: value.port,
            selected: nextSelected,
          },
          signal
        )
        if (!signal.aborted) {
          apply(next)
          flashNotice(feedback)
        }
      } catch (err) {
        if (!signal.aborted) setSelected(previousSelected)
        throw err
      }
    })
  }

  const toggleTool = (toolName: string, enabled: boolean) => {
    const nextSelected = enabled
      ? [...new Set([...selected, toolName])]
      : selected.filter((name) => name !== toolName)
    saveSelection(nextSelected, enabled ? "已启用工具共享" : "已停用工具共享")
  }

  const invalidPort =
    !/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535
  const portDirty = Boolean(value && port !== String(value.port))
  const configurations = value && clientConfiguration(value.url)
  const issuedConfigurations =
    value && issued ? clientConfiguration(value.url, issued.token) : null

  const activeCredentials = useMemo(
    () => credentialsList.filter((item) => item.kind === "agent" && item.valid),
    [credentialsList]
  )
  const revokedCredentials = useMemo(
    () =>
      credentialsList.filter((item) => item.kind === "agent" && !item.valid),
    [credentialsList]
  )
  const selectedSet = useMemo(() => new Set(selected), [selected])

  const pluginOptions = useMemo(() => {
    if (!value) return []
    const counts = new Map<string, number>()
    for (const tool of value.tools) {
      counts.set(tool.plugin, (counts.get(tool.plugin) || 0) + 1)
    }
    return [...counts.entries()].map(([id, count]) => ({
      id,
      label: pluginLabel(id),
      count,
    }))
  }, [value, pluginLabel])

  const toolParamsMap = useMemo(() => {
    const map = new Map<string, SchemaParameter[]>()
    if (!value) return map
    for (const tool of value.tools) {
      map.set(tool.name, extractParameters(tool.inputSchema))
    }
    return map
  }, [value])

  const filteredTools = useMemo(() => {
    if (!value) return []
    const keyword = query.trim().toLowerCase()
    return value.tools.filter((tool) => {
      if (pluginFilter !== "all" && tool.plugin !== pluginFilter) return false
      const enabled = selectedSet.has(tool.name)
      if (statusFilter === "enabled" && !enabled) return false
      if (statusFilter === "disabled" && enabled) return false
      if (!keyword) return true
      const params = toolParamsMap.get(tool.name) || []
      return (
        tool.name.toLowerCase().includes(keyword) ||
        shortToolName(tool).toLowerCase().includes(keyword) ||
        tool.description.toLowerCase().includes(keyword) ||
        tool.commands.some(
          (command) =>
            command.name.toLowerCase().includes(keyword) ||
            command.description.toLowerCase().includes(keyword)
        ) ||
        pluginLabel(tool.plugin).toLowerCase().includes(keyword) ||
        params.some((param) => param.name.toLowerCase().includes(keyword))
      )
    })
  }, [
    value,
    query,
    pluginFilter,
    statusFilter,
    selectedSet,
    toolParamsMap,
    pluginLabel,
  ])

  const toEnable = filteredTools.filter(
    (tool) => tool.available && !selectedSet.has(tool.name)
  )
  const toDisable = filteredTools.filter((tool) => selectedSet.has(tool.name))
  const writeCount = toEnable.filter(
    (tool) => !tool.annotations.readOnlyHint
  ).length
  const toggleAllFiltered = (enable: boolean) => {
    const targetNames = new Set(
      (enable ? toEnable : toDisable).map((tool) => tool.name)
    )
    if (!targetNames.size) return
    const nextSelected = enable
      ? [...new Set([...selected, ...targetNames])]
      : selected.filter((name) => !targetNames.has(name))
    saveSelection(
      nextSelected,
      enable
        ? `已批量启用 ${targetNames.size} 个工具`
        : `已批量停用 ${targetNames.size} 个工具`
    )
  }

  const totalPages = Math.max(1, Math.ceil(filteredTools.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pagedTools = useMemo(() => {
    const start = (safePage - 1) * pageSize
    return filteredTools.slice(start, start + pageSize)
  }, [filteredTools, safePage, pageSize])

  const orphanSelected = useMemo(() => {
    if (!value) return []
    const available = new Set(value.tools.map((tool) => tool.name))
    return selected.filter((name) => !available.has(name))
  }, [value, selected])

  const clearOrphanTools = () => {
    const orphanSet = new Set(orphanSelected)
    const nextSelected = selected.filter((name) => !orphanSet.has(name))
    saveSelection(nextSelected, `已清理 ${orphanSelected.length} 个失效工具`)
  }

  const hasActiveFilter =
    query.trim() !== "" || pluginFilter !== "all" || statusFilter !== "all"

  const resetFilters = () => {
    setQuery("")
    setPluginFilter("all")
    setStatusFilter("all")
    setPage(1)
  }

  const inspectedParams = inspectTool
    ? toolParamsMap.get(inspectTool.name) || []
    : []

  return (
    <div className="flex min-w-0 flex-col gap-4" aria-label="Moon MCP 服务">
      {error && (
        <Alert variant="destructive">
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="wrap-anywhere">{error}</AlertDescription>
          {!value && (
            <Button
              className="mt-2 justify-self-start"
              variant="outline"
              size="sm"
              onClick={refreshStatus}
            >
              重新读取
            </Button>
          )}
        </Alert>
      )}

      {(value?.issue || value?.logIssue) && (
        <Alert>
          <AlertTitle>服务需要处理</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            {value.issue || value.logIssue}
          </AlertDescription>
        </Alert>
      )}

      {!value ? (
        !error && (
          <div
            className="flex flex-col gap-4"
            role="status"
            aria-label="正在读取 MCP 服务"
          >
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-36 w-full rounded-xl" />
          </div>
        )
      ) : (
        <>
          {/* 1. 本机接入与开关 */}
          <Card aria-label="本机接入">
            <CardContent className="@container flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-sm font-semibold">
                    本机接入
                  </CardTitle>
                  <Badge variant={value.running ? "secondary" : "outline"}>
                    {value.running ? "本机监听中" : "已停止"}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    仅本机 127.0.0.1 · Streamable HTTP
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {configurations && (
                    <Dialog>
                      <DialogTrigger
                        render={
                          <Button variant="outline">
                            <Code2 data-icon="inline-start" />
                            客户端配置
                          </Button>
                        }
                      />
                      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                        <DialogHeader>
                          <DialogTitle>客户端接入配置</DialogTitle>
                          <DialogDescription>
                            {clientPreset === "dsh"
                              ? "将已签发的 Token 设为 DSH 进程的 MOON_MCP_TOKEN 环境变量，再启动 DSH。"
                              : clientPreset === "antigravity"
                                ? "将 YOUR_API_TOKEN 替换为已登记的 Token。工具默认按需加载。"
                                : "在客户端设置 MOON_MCP_TOKEN 环境变量，或填入已签发的 Token。"}
                          </DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <ClientPresetSelect
                              value={clientPreset}
                              onChange={setClientPreset}
                            />
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={pending}
                              onClick={() =>
                                void run((signal) =>
                                  copy(
                                    configurations[clientPreset],
                                    `cfg-${clientPreset}`,
                                    signal
                                  )
                                )
                              }
                            >
                              {copiedKey === `cfg-${clientPreset}` ? (
                                <Check data-icon="inline-start" />
                              ) : (
                                <Copy data-icon="inline-start" />
                              )}
                              {copiedKey === `cfg-${clientPreset}`
                                ? "已复制"
                                : "复制"}
                            </Button>
                          </div>
                          <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-5">
                            {configurations[clientPreset]}
                          </pre>
                        </div>
                      </DialogContent>
                    </Dialog>
                  )}

                  <div className="flex h-8 items-center gap-2 rounded-lg border bg-background px-2.5">
                    <Switch
                      checked={value.enabled}
                      disabled={pending}
                      aria-label="启用对外 MCP 服务"
                      onCheckedChange={(checked) =>
                        void run(async (signal) => {
                          const next = await source.setEnabled(
                            { enabled: checked, revision: value.revision },
                            signal
                          )
                          if (!signal.aborted) {
                            apply(next)
                            flashNotice(
                              checked ? "MCP 网关已启用" : "MCP 网关已停止"
                            )
                          }
                        })
                      }
                    />
                    <span className="text-xs font-medium text-foreground">
                      {value.enabled ? "已启用" : "已停用"}
                    </span>
                  </div>

                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={refreshStatus}
                  >
                    <RefreshCw data-icon="inline-start" />
                    刷新
                  </Button>
                </div>
              </div>

              <div className="grid gap-3 @2xl:grid-cols-[auto_minmax(0,1fr)] @2xl:items-center">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="moon-mcp-port"
                    className="shrink-0 text-xs font-medium text-muted-foreground"
                  >
                    端口
                  </label>
                  <Input
                    id="moon-mcp-port"
                    type="number"
                    min={1024}
                    max={65535}
                    className="h-8 w-24 font-mono text-xs"
                    value={port}
                    aria-label="固定端口"
                    aria-invalid={invalidPort}
                    aria-describedby={
                      invalidPort ? "moon-mcp-port-error" : undefined
                    }
                    disabled={pending}
                    onChange={(event) =>
                      setPortDraft(
                        event.target.value === String(value.port)
                          ? null
                          : event.target.value
                      )
                    }
                  />
                  {portDirty && (
                    <Button
                      variant="secondary"
                      disabled={pending || invalidPort}
                      onClick={() =>
                        void run(async (signal) => {
                          const next = await source.save(
                            {
                              revision: value.revision,
                              port: Number(port),
                              selected: value.selected,
                            },
                            signal
                          )
                          if (!signal.aborted) {
                            apply(next)
                            setPortDraft(null)
                            flashNotice("端口已保存")
                          }
                        })
                      }
                    >
                      {pending ? "保存中…" : "保存端口"}
                    </Button>
                  )}
                </div>

                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-xs font-medium text-muted-foreground @max-sm:sr-only">
                    接入地址
                  </span>
                  <div
                    aria-label="本机接入地址"
                    className="min-w-0 flex-1 rounded-lg bg-muted/60 px-3 py-2 font-mono text-xs break-all text-foreground select-all @max-sm:px-2"
                  >
                    {value.url}
                  </div>
                  <Button
                    variant="outline"
                    className="shrink-0 @max-sm:size-8 @max-sm:px-0"
                    disabled={pending}
                    onClick={() =>
                      void run((signal) => copy(value.url, "url", signal))
                    }
                  >
                    {copiedKey === "url" ? (
                      <Check data-icon="inline-start" />
                    ) : (
                      <Copy data-icon="inline-start" />
                    )}
                    <span className="@max-sm:sr-only">
                      {copiedKey === "url" ? "已复制" : "复制地址"}
                    </span>
                  </Button>
                </div>
              </div>

              {invalidPort && (
                <p
                  id="moon-mcp-port-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  请输入 1024–65535 之间的端口
                </p>
              )}
            </CardContent>
          </Card>

          {/* 2. Agent 专属凭据 */}
          <Card aria-label="访问凭据与 Agent 登记">
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <CardTitle className="text-sm font-semibold">
                  Agent 访问凭据
                </CardTitle>
                <CardDescription className="text-xs">
                  各 Agent 使用独立
                  Token，共用工具授权。撤销后拒绝新调用，已执行的写入不会回滚。
                </CardDescription>
              </div>
              {revokedCredentials.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground"
                  onClick={() => setShowRevoked((v) => !v)}
                >
                  {showRevoked
                    ? "隐藏已撤销记录"
                    : `已撤销记录（${revokedCredentials.length}）`}
                </Button>
              )}
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {issued && (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open) setIssued(null)
                  }}
                >
                  <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                    <DialogHeader>
                      <DialogTitle className="wrap-anywhere">
                        {issued.displayName} · Token 与客户端配置
                      </DialogTitle>
                      <DialogDescription className="break-all">
                        凭据 {issued.credentialId}
                      </DialogDescription>
                    </DialogHeader>
                    {error && (
                      <FieldError className="wrap-anywhere">{error}</FieldError>
                    )}
                    <div className="flex min-w-0 flex-col gap-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="min-w-0 flex-1 rounded border bg-background px-2.5 py-1 font-mono text-xs break-all text-foreground">
                          {issued.token}
                        </code>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => accessCredential(issued, "token")}
                        >
                          {copiedKey === "token-" + issued.credentialId ? (
                            <Check data-icon="inline-start" />
                          ) : (
                            <Copy data-icon="inline-start" />
                          )}
                          {copiedKey === "token-" + issued.credentialId
                            ? "已复制"
                            : "复制 Token"}
                        </Button>
                      </div>

                      {issuedConfigurations && (
                        <div className="flex flex-col gap-1.5 rounded-lg border bg-background/80 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <ClientPresetSelect
                              value={issuedPreset}
                              onChange={setIssuedPreset}
                            />
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={pending}
                              onClick={() => accessCredential(issued, "config")}
                            >
                              {copiedKey ===
                              "config-" +
                                issued.credentialId +
                                "-" +
                                issuedPreset
                                ? "已复制配置"
                                : issuedPreset === "dsh"
                                  ? "复制环境变量模板"
                                  : "一键复制完整配置"}
                            </Button>
                          </div>
                          {issuedPreset === "dsh" && (
                            <p className="text-xs wrap-anywhere text-muted-foreground">
                              模板不含 Token。请复制上方 Token，设置 DSH
                              进程的环境变量 MOON_MCP_TOKEN 后重新启动 DSH。
                            </p>
                          )}
                          <pre className="max-h-36 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-4 text-foreground">
                            {issuedConfigurations[issuedPreset]}
                          </pre>
                        </div>
                      )}
                    </div>
                  </DialogContent>
                </Dialog>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="moon-mcp-agent-name"
                  className="h-8 max-w-xs flex-1 text-xs"
                  value={newAgentName}
                  placeholder="客户端或 Agent 名称"
                  aria-label="登记新 Agent"
                  aria-describedby={
                    registrationError
                      ? "moon-mcp-registration-error"
                      : undefined
                  }
                  onChange={(event) => {
                    setNewAgentName(event.target.value)
                    setRegistrationError("")
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") registerAgent()
                  }}
                />
                <Button
                  disabled={pending || !newAgentName.trim()}
                  onClick={registerAgent}
                >
                  登记凭据
                </Button>
                {registrationError && (
                  <FieldError
                    id="moon-mcp-registration-error"
                    className="w-full text-xs wrap-anywhere"
                  >
                    {registrationError}
                    <span className="block text-muted-foreground">
                      最多 64
                      个字符，可用中文、字母、数字、空格、点、下划线和连字符。
                    </span>
                  </FieldError>
                )}
              </div>

              {activeCredentials.length > 0 ? (
                <div className="divide-y rounded-lg border">
                  {activeCredentials.map((item) => (
                    <div
                      key={item.credentialId}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 grow basis-64 flex-col gap-0.5">
                        <div className="flex items-start gap-2">
                          <span className="min-w-0 text-[13px] font-medium wrap-anywhere text-foreground">
                            {item.displayName}
                          </span>
                          <Badge variant="secondary" className="text-[10px]">
                            有效
                          </Badge>
                        </div>
                        <span className="font-mono text-[11px] break-all text-muted-foreground">
                          actor {item.actorId} · {item.credentialId}
                        </span>
                      </div>
                      <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => accessCredential(item, "view")}
                        >
                          查看 Token 与配置
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => accessCredential(item, "token")}
                        >
                          {copiedKey === "token-" + item.credentialId
                            ? "已复制"
                            : "复制 Token"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() =>
                            void run(async (signal) => {
                              const result = await source
                                .rotate(
                                  {
                                    actorId: item.actorId,
                                    credentialId: item.credentialId,
                                  },
                                  signal
                                )
                                .catch(async (err) => {
                                  if (!signal.aborted)
                                    await loadCredentials(signal).catch(
                                      () => {}
                                    )
                                  throw err
                                })
                              if (!signal.aborted) {
                                setIssued(result)
                                await loadCredentials(signal)
                              }
                            })
                          }
                        >
                          轮换
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={pending}
                          onClick={() => revokeAgentCredential(item)}
                        >
                          撤销
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <Empty className="border py-6">
                  <EmptyHeader>
                    <EmptyTitle className="text-sm">
                      还没有有效的 Agent 凭据
                    </EmptyTitle>
                    <EmptyDescription className="text-xs">
                      登记独立凭据后即可一键生成各客户端接入配置。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}

              {showRevoked && revokedCredentials.length > 0 && (
                <div className="divide-y rounded-lg border border-dashed bg-muted/20">
                  {revokedCredentials.map((item) => (
                    <div
                      key={item.credentialId}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground"
                    >
                      <span className="min-w-0 font-medium wrap-anywhere">
                        {item.displayName}
                      </span>
                      <span className="min-w-0 font-mono text-[11px] wrap-anywhere">
                        actor {item.actorId} · 撤销于 {item.revokedAt || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* 3. 共享工具授权 */}
          <Card aria-label="共享工具">
            <CardContent className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm font-semibold">
                    共享工具
                  </CardTitle>
                  <Badge variant="outline" className="text-[11px] tabular-nums">
                    已授权 {selected.length - orphanSelected.length} /{" "}
                    {value.tools.length}
                  </Badge>
                </div>
                {filteredTools.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending || !toEnable.length}
                      onClick={() => toggleAllFiltered(true)}
                    >
                      启用 {toEnable.length} 项（含 {writeCount} 项写入）
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending || !toDisable.length}
                      onClick={() => toggleAllFiltered(false)}
                    >
                      停用 {toDisable.length} 项
                    </Button>
                  </div>
                )}
              </div>

              <p className="text-xs text-muted-foreground">
                批量操作覆盖筛选结果的所有分页。所有 Agent
                共用授权，启用聚合工具会开放其中全部操作。点按工具查看范围。
              </p>
              {orphanSelected.length > 0 && (
                <Collapsible className="min-w-0 rounded-lg border border-dashed bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CollapsibleTrigger className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md font-medium outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&[data-open]>svg]:rotate-90">
                      <ChevronRight className="size-3.5 transition-transform" />
                      不可用工具（{orphanSelected.length}）
                    </CollapsibleTrigger>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={pending}
                      onClick={clearOrphanTools}
                    >
                      <Trash2 data-icon="inline-start" />
                      清除这 {orphanSelected.length} 项授权
                    </Button>
                  </div>
                  <p className="mt-1.5">
                    保留授权时，同名工具恢复后会重新共享。清除后需重新授权。新名称不会继承旧授权。
                  </p>
                  <CollapsibleContent>
                    <ul className="mt-2 max-h-48 divide-y overflow-y-auto border-t font-mono text-foreground">
                      {orphanSelected.map((name) => (
                        <li key={name} className="py-1.5 wrap-anywhere">
                          {name}
                        </li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              )}

              {value.tools.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <InputGroup className="min-w-[180px] flex-1">
                    <InputGroupAddon align="inline-start">
                      <Search />
                    </InputGroupAddon>
                    <InputGroupInput
                      aria-label="搜索工具"
                      className="text-xs"
                      placeholder="搜索工具、子操作、描述或参数…"
                      value={query}
                      onChange={(event) => {
                        setQuery(event.target.value)
                        setPage(1)
                      }}
                    />
                    {query && (
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-xs"
                          aria-label="清除搜索"
                          onClick={() => {
                            setQuery("")
                            setPage(1)
                          }}
                        >
                          <X />
                        </InputGroupButton>
                      </InputGroupAddon>
                    )}
                  </InputGroup>

                  {pluginOptions.length > 1 && (
                    <Select
                      value={pluginFilter}
                      onValueChange={(next) => {
                        setPluginFilter(next)
                        setPage(1)
                      }}
                    >
                      <SelectTrigger
                        aria-label="按插件分组筛选"
                        className="h-8 w-[168px] text-xs"
                      >
                        <SelectValue placeholder="全部分组" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="all" className="text-xs">
                            全部分组（{value.tools.length}）
                          </SelectItem>
                          {pluginOptions.map((option) => (
                            <SelectItem
                              key={option.id}
                              value={option.id}
                              className="text-xs"
                            >
                              {option.label}（{option.count}）
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}

                  <Tabs
                    value={statusFilter}
                    onValueChange={(next) => {
                      setStatusFilter(next as StatusFilter)
                      setPage(1)
                    }}
                  >
                    <TabsList aria-label="按启用状态筛选">
                      {(
                        [
                          { id: "all", label: "全部" },
                          { id: "enabled", label: "已启用" },
                          { id: "disabled", label: "未启用" },
                        ] as const
                      ).map((item) => (
                        <TabsTrigger
                          key={item.id}
                          value={item.id}
                          className="text-xs"
                        >
                          {item.label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                </div>
              )}

              {value.tools.length === 0 ? (
                <Empty className="border">
                  <EmptyHeader>
                    <EmptyTitle>没有可共享工具</EmptyTitle>
                    <EmptyDescription>
                      先启用声明了共享工具的插件（如会话工作台、OpenCLI
                      等），再刷新状态。
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : filteredTools.length === 0 ? (
                <Empty className="border py-8">
                  <EmptyHeader>
                    <EmptyTitle>没有匹配的工具</EmptyTitle>
                    <EmptyDescription>
                      调整搜索关键词或筛选条件以查看可用工具。
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={resetFilters}
                    >
                      重置筛选
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : (
                <>
                  <div className="@container overflow-hidden rounded-lg border">
                    <Table className="table-fixed">
                      <TableHeader className="bg-muted/50">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="h-9 w-[30%] px-3 pl-4 text-left text-xs font-semibold text-muted-foreground @min-[540px]:w-[116px]">
                            分组
                          </TableHead>
                          <TableHead className="h-9 px-3 text-left text-xs font-semibold text-muted-foreground @min-[540px]:w-[196px]">
                            工具名称
                          </TableHead>
                          <TableHead className="hidden h-9 px-3 text-left text-xs font-semibold text-muted-foreground @min-[540px]:table-cell">
                            描述
                          </TableHead>
                          <TableHead className="h-9 w-[72px] px-3 pr-4 text-right text-xs font-semibold text-muted-foreground">
                            启用
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pagedTools.map((tool) => {
                          const enabled = selectedSet.has(tool.name)
                          const shortName = shortToolName(tool)
                          return (
                            <TableRow
                              key={tool.name}
                              className="cursor-pointer"
                              onClick={() => setInspectTool(tool)}
                            >
                              <TableCell className="px-3 py-2.5 pl-4 text-left text-xs text-muted-foreground">
                                <span
                                  title={pluginLabel(tool.plugin)}
                                  className="block truncate"
                                >
                                  {pluginLabel(tool.plugin)}
                                </span>
                              </TableCell>
                              <TableCell className="px-3 py-2.5 text-left">
                                <button
                                  type="button"
                                  aria-label={`查看 ${tool.name} 详情`}
                                  title={tool.name}
                                  className="block max-w-full truncate font-mono text-xs font-medium text-foreground hover:underline"
                                >
                                  {shortName}
                                </button>
                                <span className="text-xs text-muted-foreground">
                                  {!tool.available
                                    ? "只读模式暂停"
                                    : tool.annotations.readOnlyHint
                                      ? "只读"
                                      : tool.annotations.destructiveHint
                                        ? "破坏性写入"
                                        : "可写入"}
                                </span>
                              </TableCell>
                              <TableCell className="hidden px-3 py-2.5 text-left text-xs text-muted-foreground @min-[540px]:table-cell">
                                <span
                                  title={tool.description}
                                  className="block truncate"
                                >
                                  {tool.description || "—"}
                                </span>
                              </TableCell>
                              <TableCell
                                className="px-3 py-2.5 pr-4 text-right"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <div className="flex items-center justify-end">
                                  <Switch
                                    size="sm"
                                    aria-label={`启用 ${tool.name}`}
                                    checked={enabled}
                                    disabled={
                                      pending || (!tool.available && !enabled)
                                    }
                                    onCheckedChange={(next) =>
                                      toggleTool(tool.name, next)
                                    }
                                  />
                                </div>
                              </TableCell>
                            </TableRow>
                          )
                        })}
                      </TableBody>
                    </Table>
                  </div>

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground"
                    aria-label="表格分页"
                  >
                    <span>
                      {hasActiveFilter
                        ? `筛选结果 ${filteredTools.length} 项（共 ${value.tools.length} 项）`
                        : `共 ${value.tools.length} 项`}
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-1.5">
                        <span>每页</span>
                        <Select
                          value={String(pageSize)}
                          onValueChange={(next) => {
                            setPageSize(Number(next))
                            setPage(1)
                          }}
                        >
                          <SelectTrigger
                            aria-label="每页显示条数"
                            className="h-8 w-[72px] text-xs"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              <SelectItem value="10" className="text-xs">
                                10
                              </SelectItem>
                              <SelectItem value="20" className="text-xs">
                                20
                              </SelectItem>
                              <SelectItem value="50" className="text-xs">
                                50
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>
                      <span className="tabular-nums">
                        第 {safePage} / {totalPages} 页
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="第一页"
                          disabled={safePage <= 1}
                          onClick={() => setPage(1)}
                        >
                          <ChevronsLeft />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="上一页"
                          disabled={safePage <= 1}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronLeft />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="下一页"
                          disabled={safePage >= totalPages}
                          onClick={() =>
                            setPage((p) => Math.min(totalPages, p + 1))
                          }
                        >
                          <ChevronRight />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="最后一页"
                          disabled={safePage >= totalPages}
                          onClick={() => setPage(totalPages)}
                        >
                          <ChevronsRight />
                        </Button>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Dialog
        open={Boolean(inspectTool)}
        onOpenChange={(open) => {
          if (!open) setInspectTool(null)
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          {inspectTool && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className="font-mono text-base">
                    {shortToolName(inspectTool)}
                  </DialogTitle>
                  <Badge variant="secondary">
                    {pluginLabel(inspectTool.plugin)}
                  </Badge>
                </div>
                <DialogDescription className="flex items-center gap-2 font-mono text-xs">
                  <span className="min-w-0 break-all">{inspectTool.name}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-label="复制完整工具名"
                    className="text-muted-foreground"
                    onClick={() =>
                      void run((signal) =>
                        copy(inspectTool.name, "inspect-name", signal)
                      )
                    }
                  >
                    {copiedKey === "inspect-name" ? (
                      <Check data-icon="inline-start" />
                    ) : (
                      <Copy data-icon="inline-start" />
                    )}
                    {copiedKey === "inspect-name" ? "已复制" : "复制"}
                  </Button>
                </DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    工具描述
                  </span>
                  <p className="rounded-lg border bg-muted/30 p-3 text-xs leading-5 wrap-anywhere text-foreground">
                    {inspectTool.description || "未提供描述"}
                  </p>
                  {!inspectTool.available && (
                    <p className="text-xs">
                      插件处于只读模式，写入工具暂停共享。退出只读模式后会恢复保留的授权。
                    </p>
                  )}
                  {inspectTool.commands.length > 0 && (
                    <div className="mt-2 min-w-0 space-y-2 text-xs">
                      <p className="text-muted-foreground">
                        授权包含以下 {inspectTool.commands.length}{" "}
                        个操作，展开查看参数
                      </p>
                      {inspectTool.commands.map((command) => (
                        <details
                          key={command.name}
                          className="rounded-md border p-2 wrap-anywhere"
                        >
                          <summary className="cursor-pointer leading-5">
                            <code>{command.name}</code> ·{" "}
                            {command.effect === "read" ? "只读" : "写入"}
                            <span className="block text-muted-foreground">
                              {command.description}
                            </span>
                          </summary>
                          <pre className="mt-2 max-h-56 overflow-auto rounded bg-muted p-2 text-[11px]">
                            {JSON.stringify(command.inputSchema, null, 2)}
                          </pre>
                        </details>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    入参定义（{inspectedParams.length}）
                  </span>
                  {inspectedParams.length === 0 ? (
                    <Empty className="border py-4">
                      <EmptyHeader>
                        <EmptyDescription className="text-xs">
                          该工具无需入参。
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <div className="max-h-60 overflow-y-auto rounded-lg border">
                      <Table>
                        <TableHeader className="bg-muted/50">
                          <TableRow className="hover:bg-transparent">
                            <TableHead className="h-9 px-3 pl-4 text-left text-xs font-semibold text-muted-foreground">
                              参数名
                            </TableHead>
                            <TableHead className="h-9 px-3 text-left text-xs font-semibold text-muted-foreground">
                              类型
                            </TableHead>
                            <TableHead className="h-9 w-[64px] px-3 text-left text-xs font-semibold text-muted-foreground">
                              必填
                            </TableHead>
                            <TableHead className="h-9 px-3 pr-4 text-left text-xs font-semibold text-muted-foreground">
                              说明
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {inspectedParams.map((param) => (
                            <TableRow key={param.name}>
                              <TableCell className="px-3 py-2.5 pl-4 text-left font-mono text-xs font-medium">
                                {param.name}
                              </TableCell>
                              <TableCell className="px-3 py-2.5 text-left font-mono text-xs text-muted-foreground">
                                {param.type}
                              </TableCell>
                              <TableCell className="px-3 py-2.5 text-left text-xs">
                                {param.required ? (
                                  <span className="font-medium text-foreground">
                                    必填
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground">
                                    可选
                                  </span>
                                )}
                              </TableCell>
                              <TableCell className="px-3 py-2.5 pr-4 text-left text-xs whitespace-normal text-muted-foreground">
                                {param.description || "—"}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>

                <Collapsible className="border-t pt-3">
                  <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground select-none hover:text-foreground [&[data-open]>svg]:rotate-90">
                    <ChevronRight className="size-3.5 transition-transform" />
                    原始 JSON Schema
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-5">
                      {JSON.stringify(inspectTool.inputSchema, null, 2)}
                    </pre>
                  </CollapsibleContent>
                </Collapsible>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function McpGatewaySettings() {
  return <Page />
}

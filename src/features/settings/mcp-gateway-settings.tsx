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
  reveal: (signal) => rpcCall("mcpGatewayReveal", {}, signal),
  reset: (revision, signal) => rpcCall("mcpGatewayReset", { revision }, signal),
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
  }`,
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

type ClientPresetKey = "codex" | "claudeCode" | "cursor" | "dsh"

const CLIENT_PRESETS: Array<{ key: ClientPresetKey; label: string }> = [
  { key: "codex", label: "Codex (config.toml)" },
  { key: "claudeCode", label: "Claude Code (.mcp.json)" },
  { key: "cursor", label: "Cursor (mcp.json)" },
  { key: "dsh", label: "DSH (cordis.yml)" },
]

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
  const [port, setPort] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const [token, setToken] = useState("")
  const [credentialsList, setCredentialsList] = useState<
    RegisteredCredential[]
  >([])
  const [newAgentName, setNewAgentName] = useState("")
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
    if (!signal.aborted) setCredentialsList(result.credentials)
  }

  const apply = (next: McpServiceStatus) => {
    setValue(next)
    setPort(String(next.port))
    setSelected(next.selected)
    setToken("")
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
  const portDirty = Boolean(value && Number(port) !== value.port)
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
  const hasLegacy = credentialsList.some(({ kind }) => kind === "legacy")
  const hasActiveLegacy = credentialsList.some(
    ({ kind, valid }) => kind === "legacy" && valid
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

  const allFilteredEnabled =
    filteredTools.length > 0 &&
    filteredTools.every((tool) => selectedSet.has(tool.name))

  const toggleAllFiltered = (enable: boolean) => {
    if (!filteredTools.length) return
    const targetNames = new Set(filteredTools.map((t) => t.name))
    const nextSelected = enable
      ? [...new Set([...selected, ...targetNames])]
      : selected.filter((name) => !targetNames.has(name))
    saveSelection(
      nextSelected,
      enable
        ? `已批量启用 ${filteredTools.length} 个工具`
        : `已批量停用 ${filteredTools.length} 个工具`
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
            <CardContent className="flex flex-col gap-4">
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
                      <DialogContent className="sm:max-w-xl">
                        <DialogHeader>
                          <DialogTitle>客户端接入配置</DialogTitle>
                          <DialogDescription>
                            在外部客户端中将环境变量 MOON_MCP_TOKEN
                            设为已登记的凭据，或直接填入签发的 Token。
                          </DialogDescription>
                        </DialogHeader>
                        <div className="flex flex-col gap-3">
                          <Tabs
                            value={clientPreset}
                            onValueChange={(next) =>
                              setClientPreset(next as ClientPresetKey)
                            }
                          >
                            <TabsList className="flex-wrap">
                              {CLIENT_PRESETS.map((preset) => (
                                <TabsTrigger
                                  key={preset.key}
                                  value={preset.key}
                                  className="text-xs"
                                >
                                  {preset.label}
                                </TabsTrigger>
                              ))}
                            </TabsList>
                          </Tabs>
                          <div className="relative">
                            <Button
                              size="sm"
                              variant="outline"
                              className="absolute top-2 right-2"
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
                            <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/40 p-3 pr-20 font-mono text-xs leading-5">
                              {configurations[clientPreset]}
                            </pre>
                          </div>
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

              <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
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
                    onChange={(event) => setPort(event.target.value)}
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
                  <span className="shrink-0 text-xs font-medium text-muted-foreground">
                    接入地址
                  </span>
                  <div
                    aria-label="本机接入地址"
                    className="flex h-8 min-w-0 flex-1 items-center rounded-lg bg-muted/60 px-3 font-mono text-xs text-foreground"
                  >
                    <span className="truncate select-all">{value.url}</span>
                  </div>
                  <Button
                    variant="outline"
                    className="shrink-0"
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
                    {copiedKey === "url" ? "已复制" : "复制地址"}
                  </Button>
                </div>
              </div>

              {invalidPort && (
                <p className="text-xs text-destructive">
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
                  为每个外部 Agent 登记独立 Bearer Token；撤销后立即断开其会话。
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
                <Alert className="border-primary/30 bg-primary/5">
                  <AlertTitle className="flex items-center justify-between text-xs font-semibold">
                    <span>
                      已签发新凭据（仅本次显示 · actor {issued.actorId}）
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setIssued(null)}
                    >
                      关闭
                    </Button>
                  </AlertTitle>
                  <AlertDescription className="mt-2 flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="min-w-0 flex-1 rounded border bg-background px-2.5 py-1 font-mono text-xs break-all text-foreground">
                        {issued.token}
                      </code>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() =>
                          void run((signal) =>
                            copy(issued.token, "issued-token", signal)
                          )
                        }
                      >
                        {copiedKey === "issued-token" ? (
                          <Check data-icon="inline-start" />
                        ) : (
                          <Copy data-icon="inline-start" />
                        )}
                        {copiedKey === "issued-token" ? "已复制" : "复制 Token"}
                      </Button>
                    </div>

                    {issuedConfigurations && (
                      <div className="flex flex-col gap-1.5 rounded-lg border bg-background/80 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Tabs
                            value={issuedPreset}
                            onValueChange={(next) =>
                              setIssuedPreset(next as ClientPresetKey)
                            }
                          >
                            <TabsList className="h-7 flex-wrap">
                              {CLIENT_PRESETS.map((preset) => (
                                <TabsTrigger
                                  key={preset.key}
                                  value={preset.key}
                                  className="px-2 text-[11px]"
                                >
                                  {preset.label}
                                </TabsTrigger>
                              ))}
                            </TabsList>
                          </Tabs>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              void run((signal) =>
                                copy(
                                  issuedConfigurations[issuedPreset],
                                  "issued-cfg",
                                  signal
                                )
                              )
                            }
                          >
                            {copiedKey === "issued-cfg"
                              ? "已复制配置"
                              : "一键复制完整配置"}
                          </Button>
                        </div>
                        <pre className="max-h-36 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-4 text-foreground">
                          {issuedConfigurations[issuedPreset]}
                        </pre>
                      </div>
                    )}
                  </AlertDescription>
                </Alert>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="moon-mcp-agent-name"
                  className="h-8 max-w-xs flex-1 text-xs"
                  value={newAgentName}
                  placeholder="输入客户端或 Agent 名称，如：Claude Code"
                  aria-label="登记新 Agent"
                  onChange={(event) => setNewAgentName(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      newAgentName.trim() &&
                      !pending
                    ) {
                      void run(async (signal) => {
                        const result = await source.register(
                          { displayName: newAgentName.trim() },
                          signal
                        )
                        if (!signal.aborted) {
                          setIssued(result)
                          setNewAgentName("")
                          await loadCredentials(signal)
                        }
                      })
                    }
                  }}
                />
                <Button
                  disabled={pending || !newAgentName.trim()}
                  onClick={() =>
                    void run(async (signal) => {
                      const result = await source.register(
                        { displayName: newAgentName.trim() },
                        signal
                      )
                      if (!signal.aborted) {
                        setIssued(result)
                        setNewAgentName("")
                        await loadCredentials(signal)
                      }
                    })
                  }
                >
                  登记凭据
                </Button>
              </div>

              {activeCredentials.length > 0 ? (
                <div className="divide-y rounded-lg border">
                  {activeCredentials.map((item) => (
                    <div
                      key={item.credentialId}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-foreground">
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
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending}
                          onClick={() =>
                            void run(async (signal) => {
                              const result = await source.rotate(
                                { actorId: item.actorId },
                                signal
                              )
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
                          onClick={() =>
                            void run(async (signal) => {
                              const next = await source.revoke(
                                { credentialId: item.credentialId },
                                signal
                              )
                              if (!signal.aborted) {
                                apply(next)
                                await loadCredentials(signal)
                                flashNotice("凭据已撤销，对应连接已关闭")
                              }
                            })
                          }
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
                      <span className="font-medium">{item.displayName}</span>
                      <span className="font-mono text-[11px]">
                        actor {item.actorId} · 撤销于 {item.revokedAt || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {hasLegacy && (
                <Collapsible className="border-t pt-2.5 text-xs">
                  <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 font-medium text-muted-foreground select-none hover:text-foreground [&[data-panel-open]>svg]:rotate-90">
                    <ChevronRight className="size-3.5 transition-transform" />
                    兼容旧共享访问 Token（不推荐，无法访问笔记工作台工具）
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Input
                      id="moon-mcp-token"
                      readOnly
                      className="h-8 max-w-xs flex-1 font-mono text-xs"
                      type={token ? "text" : "password"}
                      value={token || "••••••••••••••••"}
                    />
                    <Button
                      variant="outline"
                      disabled={pending || !hasActiveLegacy}
                      onClick={() =>
                        token
                          ? setToken("")
                          : void run(async (signal) => {
                              const result = await source.reveal(signal)
                              if (!signal.aborted) setToken(result.token)
                            })
                      }
                    >
                      {token ? "隐藏" : "显示"}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={pending || !hasActiveLegacy}
                      onClick={() =>
                        void run(async (signal) => {
                          const result = await source.reveal(signal)
                          if (!signal.aborted)
                            await copy(result.token, "shared-token", signal)
                        })
                      }
                    >
                      复制
                    </Button>
                    <Button
                      variant="destructive"
                      disabled={pending}
                      onClick={() =>
                        void run(async (signal) => {
                          const next = await source.reset(
                            value.revision,
                            signal
                          )
                          if (!signal.aborted) {
                            apply(next)
                            await loadCredentials(signal)
                            flashNotice("旧共享 Token 已重置")
                          }
                        })
                      }
                    >
                      重置
                    </Button>
                  </CollapsibleContent>
                </Collapsible>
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
                    已启用 {selected.length} / {value.tools.length}
                  </Badge>
                </div>
                {filteredTools.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending || allFilteredEnabled}
                      onClick={() => toggleAllFiltered(true)}
                    >
                      全部启用
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={
                        pending ||
                        filteredTools.every((t) => !selectedSet.has(t.name))
                      }
                      onClick={() => toggleAllFiltered(false)}
                    >
                      全部停用
                    </Button>
                  </div>
                )}
              </div>

              {orphanSelected.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    有 {orphanSelected.length} 个已勾选工具所属的插件当前已停用
                  </span>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={pending}
                    onClick={clearOrphanTools}
                  >
                    <Trash2 data-icon="inline-start" />
                    一键清理
                  </Button>
                </div>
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
                      placeholder="搜索工具名、描述或参数…"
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
                  <div className="overflow-hidden rounded-lg border">
                    <Table className="min-w-[540px] table-fixed">
                      <TableHeader className="bg-muted/50">
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="h-9 w-[116px] px-3 pl-4 text-left text-xs font-semibold text-muted-foreground">
                            分组
                          </TableHead>
                          <TableHead className="h-9 w-[196px] px-3 text-left text-xs font-semibold text-muted-foreground">
                            工具名称
                          </TableHead>
                          <TableHead className="h-9 px-3 text-left text-xs font-semibold text-muted-foreground">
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
                                <span
                                  title={tool.name}
                                  className="block truncate font-mono text-xs font-medium text-foreground"
                                >
                                  {shortName}
                                </span>
                              </TableCell>
                              <TableCell className="px-3 py-2.5 text-left text-xs text-muted-foreground">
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
                                    aria-label={`启用 ${shortName}`}
                                    checked={enabled}
                                    disabled={pending}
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
        <DialogContent className="sm:max-w-xl">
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
                  <span>{inspectTool.name}</span>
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
                  <p className="rounded-lg border bg-muted/30 p-3 text-xs leading-5 text-foreground">
                    {inspectTool.description || "未提供描述"}
                  </p>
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
                  <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground select-none hover:text-foreground [&[data-panel-open]>svg]:rotate-90">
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

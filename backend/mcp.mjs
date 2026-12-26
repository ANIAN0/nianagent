import { loadPiSdk, loadPiMcpConfig } from "./pi-sdk.mjs"
import { settleResources } from "./close-resources.mjs"
import { mkdir, readFile, realpath, stat } from "node:fs/promises"
import { compactWriteReceipts } from "./write-receipt-archive.mjs"
import { replaceJson, withAcquiredLock } from "./atomic-file.mjs"
import { join, resolve } from "node:path"
import { homedir } from "node:os"
import { createHash } from "node:crypto"
import lockfile from "proper-lockfile"
import { assertSchema, schemas } from "./schema.mjs"
import { operationError } from "./operation-issue.mjs"
import { recordedWrite, validateWriteReceipts } from "./write-receipts.mjs"
import {
  readMoonProjectMeta,
  projectDirectory,
} from "./project-authorization.mjs"
import { requestContext } from "./request-context.mjs"

const check = (value, message) => {
  if (!value) throw new Error(message)
}
const fingerprint = (value) =>
  createHash("sha256")
    .update(JSON.stringify(value) ?? "null")
    .digest("hex")
const identity = (name) => name.replaceAll("-", "_")
function values(entries) {
  const result = Object.create(null)
  for (const { name, value } of entries) {
    check(
      name.trim() === name && name && !Object.hasOwn(result, name),
      "环境变量或请求头名称为空、重复或有首尾空格。"
    )
    check(
      !value.startsWith("!"),
      "环境变量和请求头支持字面值或 ${变量名}，不支持命令表达式。"
    )
    result[name] = value
  }
  return result
}
function expand(value) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key) => {
    check(process.env[key] !== undefined, `缺少环境变量 ${key}。`)
    return process.env[key]
  })
}
const home = (value) =>
  value.startsWith("~/") || value.startsWith("~\\")
    ? join(homedir(), value.slice(2))
    : value
export function mcpToolNames(server, tools) {
  const plain = tools.map((tool) =>
    `mcp__${server}__${tool.name}`.replace(/[^A-Za-z0-9_]/g, "_")
  )
  return tools.map((tool, index) => {
    const name = plain[index]
    const collision = plain.some((other, i) => i !== index && other === name)
    const hash = createHash("sha256")
      .update(`${server}\0${tool.name}`)
      .digest("hex")
      .slice(0, 8)
    return name.length <= 64 && !collision
      ? name
      : `${name.slice(0, 55)}_${hash}`
  })
}
export function configurationToPi(configuration) {
  assertSchema(schemas.McpConfiguration, configuration)
  check(
    !["__proto__", "constructor", "prototype"].includes(configuration.name),
    "此服务名称不可用，请更换名称。"
  )
  check(configuration.timeout <= 120, "请求超时必须在 1–120 秒之间。")
  const env = values(configuration.env)
  const headers = values(configuration.headers)
  check(
    Object.keys(env).every((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)),
    "环境变量名称格式无效。"
  )
  check(
    Object.keys(headers).every((name) =>
      /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)
    ) && Object.values(headers).every((value) => !/[\r\n]/.test(value)),
    "请求头名称或值无效。"
  )
  const common = {
    enabled: configuration.enabled,
    exposure: configuration.exposure,
    description: configuration.description,
    timeout: configuration.timeout,
  }
  if (configuration.transport === "stdio") {
    check(
      configuration.command.trim().length > 0 &&
        !/[\r\n]/.test(configuration.command),
      "请填写单一可执行文件，参数另行填写。"
    )
    return {
      ...common,
      command: configuration.command,
      args: configuration.args,
      ...(configuration.cwd ? { cwd: configuration.cwd } : {}),
      ...(configuration.env.length ? { env } : {}),
    }
  }
  let url
  try {
    url = new URL(configuration.url)
  } catch {
    throw new Error("请输入有效的 Streamable HTTP 地址。")
  }
  check(
    ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hash,
    "服务地址仅支持 HTTP/HTTPS，不包含账号、密码或片段。"
  )
  return {
    ...common,
    url: configuration.url,
    ...(configuration.headers.length ? { headers } : {}),
  }
}
function fromPi(name, config) {
  const configuration = {
    name,
    transport: config.url ? "http" : "stdio",
    command: config.command || "",
    args: config.args || [],
    cwd: config.cwd || "",
    env: Object.entries(config.env || {}).map(([name, value]) => ({
      name,
      value,
    })),
    url: config.url || "",
    headers: Object.entries(config.headers || {}).map(([name, value]) => ({
      name,
      value,
    })),
    description: config.description || "",
    enabled: config.enabled !== false,
    exposure: config.exposure || "codemode",
    timeout: config.timeout || 60,
  }
  configurationToPi(configuration)
  check(
    !config.type || ["stdio", "http", "streamable-http"].includes(config.type),
    "不支持旧 SSE 传输。"
  )
  return configuration
}
// SDK close detaches its resource before awaiting physical cleanup. Concurrent
// callers must await the same owned close rather than a later early return.
function ownClose(resource) {
  const close = resource.close.bind(resource)
  let closing
  resource.close = () => (closing ??= Promise.resolve().then(close))
  return resource
}
export function createMcpTransport(
  { StdioTransport, StreamableHttpTransport, McpAuthRequiredError },
  entry,
  cwd,
  authProvider,
  onStatus = () => {}
) {
  const config = entry.config
  let transport
  if (config.url)
    transport = new StreamableHttpTransport({
      url: config.url,
      headers: Object.fromEntries(
        Object.entries(config.headers || {}).map(([key, value]) => [
          key,
          expand(value),
        ])
      ),
      authProvider,
    })
  else
    transport = new StdioTransport({
      command: home(config.command),
      args: (config.args || []).map(home),
      cwd: config.cwd ? resolve(cwd, home(config.cwd)) : cwd,
      env: Object.fromEntries(
        Object.entries(config.env || {}).map(([key, value]) => [
          key,
          expand(value),
        ])
      ),
      stderr: "pipe",
    })
  ownClose(transport)
  const requests = new Map()
  let lastStatus
  const publish = (status) => {
    lastStatus = status
    onStatus(status)
  }
  const send = transport.send.bind(transport)
  transport.send = (message, options) => {
    const signal = options?.signal
    if (message.id !== undefined && message.method) {
      requests.set(message.id, message.method)
      // Pi aborts this signal when it stops waiting, including after a reply.
      signal?.addEventListener("abort", () => requests.delete(message.id), {
        once: true,
      })
    }
    return Promise.resolve()
      .then(() => {
        signal?.throwIfAborted()
        return send(message, options)
      })
      .catch((error) => {
        requests.delete(message.id)
        if (signal?.aborted) throw error
        publish({
          state: isAuthError(error, McpAuthRequiredError)
            ? "needs-auth"
            : "failed",
          error: safeMcpError(error, config, McpAuthRequiredError),
        })
        throw error
      })
  }
  transport.onMessage((message) => {
    if (message.id === undefined || !requests.has(message.id)) return
    const method = requests.get(message.id)
    requests.delete(message.id)
    if (message.error)
      publish({
        state: "failed",
        error: "服务返回协议错误，请检查服务器日志。",
      })
    else if (method === "tools/list") publish({ state: "connected", error: "" })
  })
  transport.onError((error) =>
    publish({
      state: isAuthError(error, McpAuthRequiredError) ? "needs-auth" : "failed",
      error: safeMcpError(error, config, McpAuthRequiredError),
    })
  )
  transport.onClose(() => {
    if (!["failed", "needs-auth"].includes(lastStatus?.state))
      publish({
        state: "disconnected",
        error: "连接已关闭；下一次调用会由 Pi 重连。",
      })
  })
  return transport
}
const isAuthError = (error, McpAuthRequiredError) =>
  (McpAuthRequiredError && error instanceof McpAuthRequiredError) ||
  error?.name === "McpOAuthAuthorizationRequiredError" ||
  [401, 403].includes(error?.status)
export function safeMcpError(error, config, McpAuthRequiredError) {
  if (isAuthError(error, McpAuthRequiredError))
    return "服务需要授权，请配置有效凭据后重新测试。"
  if (error?.code === "ENOENT")
    return "找不到可执行文件，请检查命令路径及运行依赖。"
  if (error?.code === "EACCES") return "无法访问可执行文件或目录，请检查权限。"
  if (error?.name === "McpTimeoutError" || error?.name === "TimeoutError")
    return "连接或协议请求超时，请检查服务是否响应。"
  if (typeof error?.status === "number")
    return `服务返回 HTTP ${error.status}，请检查服务地址和凭据。`
  if (error instanceof TypeError)
    return "无法连接服务，请检查地址、网络和服务器状态。"
  if (error?.message?.includes("缺少环境变量")) return error.message
  return config?.url
    ? "HTTP 服务连接或协议初始化失败，请检查服务地址、凭据及服务器日志。"
    : "本地服务启动或协议初始化失败，请检查命令、参数、环境和服务器日志。"
}

export class McpService {
  constructor(directory) {
    this.directory = join(directory, "agent")
    this.file = join(this.directory, "mcp.json")
    this.tests = new Map()
    this.clients = new Set()
    this.runtime = new Map()
    this.toolSources = new Map()
    this.closed = false
  }
  async runtimeCredentials() {
    this.credentials ??= import("@earendil-works/pi-mcp/oauth").then(
      ({ MemoryOAuthStateStore }) =>
        this.createCredentials(MemoryOAuthStateStore)
    )
    return this.credentials
  }
  createCredentials(MemoryOAuthStateStore) {
    // OAuth account management is outside this module. An explicit isolated
    // store prevents the native extension from reading another Pi CLI's tokens.
    const oauth = new Map()
    const key = (name, url) => `${identity(name)}|${new URL(url).href}`
    return {
      forServer: (name, url) => {
        const id = key(name, url)
        if (!oauth.has(id)) oauth.set(id, new MemoryOAuthStateStore())
        const store = oauth.get(id)
        return {
          load: () => store.load(),
          save: (state) => store.save(state),
          withRefreshLock: (action) => action(),
        }
      },
      tokens: (name, url) => oauth.get(key(name, url))?.load()?.tokens,
      remove: (name, url) => oauth.delete(key(name, url)),
    }
  }
  async document() {
    let document
    try {
      document = JSON.parse(await readFile(this.file, "utf8"))
    } catch (error) {
      if (error.code === "ENOENT")
        return { mcpServers: {}, moonRevisions: {}, moonDiscovery: {} }
      throw new Error("MCP 配置文件损坏或不可读取，原文件未覆盖。", {
        cause: error,
      })
    }
    check(
      document &&
        document.mcpServers &&
        typeof document.mcpServers === "object" &&
        !Array.isArray(document.mcpServers),
      "MCP 配置文件结构损坏，原文件未覆盖。"
    )
    document.moonRevisions ??= {}
    document.moonDiscovery ??= {}
    validateWriteReceipts(document.writeReceipts)
    return document
  }
  record(name, config, document) {
    const configuration = fromPi(name, config)
    const stamp = document.moonRevisions[name]
    const hash = fingerprint(config)
    const revision =
      stamp?.hash === hash ? stamp.revision : (stamp?.revision || 0) + 1
    const test = [this.tests.get(name), document.moonDiscovery[name]].find(
      (value) => value?.hash === hash
    )
    const states = [...this.runtime.values()]
      .map((owner) => owner.get(name))
      .filter(Boolean)
    const connections = states.filter(
      (state) => state.state === "connected"
    ).length
    const current =
      states.find(
        (state) => state.state === "failed" || state.state === "needs-auth"
      ) ||
      states.find((state) => state.state === "connecting") ||
      states.find((state) => state.state === "connected") ||
      states[0]
    return {
      configuration,
      revision,
      source: this.file,
      ...(test?.hash === hash ? { test: test.result } : {}),
      ...(current ? { runtime: { ...current, connections } } : {}),
    }
  }
  async list(signal) {
    signal?.throwIfAborted()
    const document = await this.document()
    signal?.throwIfAborted()
    const records = Object.entries(document.mcpServers).map(([name, config]) =>
      this.record(name, config, document)
    )
    for (const record of records)
      for (const tool of record.test?.tools || [])
        this.toolSources.set(tool.id, `MCP · ${record.configuration.name}`)
    return records
  }
  toolSource(name) {
    return (
      this.toolSources.get(name) ||
      (name.startsWith("mcp__")
        ? `MCP · ${name.slice(5).split("__")[0]}`
        : undefined)
    )
  }
  async mutate(action, signal) {
    check(!this.closed, "MCP 服务已关闭。")
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const unlock = await lockfile.lock(this.directory, {
      realpath: false,
      retries: { retries: 30, minTimeout: 30, maxTimeout: 300 },
    })
    return withAcquiredLock(unlock, async (committed) => {
      signal?.throwIfAborted()
      const document = await this.document()
      await compactWriteReceipts(this, document, signal)
      const result = await action(document)
      check(!this.closed, "MCP 服务已关闭。")
      await replaceJson(this.file, document, { signal, pretty: true })
      committed()
      return result
    })
  }
  receiptStore() {
    return {
      file: this.file,
      read: () => this.document(),
      update: (change, signal) => this.mutate(change, signal),
    }
  }
  async save(configuration, revision, signal, operationRequestId) {
    return recordedWrite({
      store: this.receiptStore(),
      operation: "mcpSave",
      targetId: configuration.name,
      input: { configuration, revision },
      requestId: operationRequestId,
      signal,
      action: (commit) =>
        this.saveConfiguration(configuration, revision, signal, commit),
      replay: async () => {
        const current = (await this.list(signal)).find(
          (record) => record.configuration.name === configuration.name
        )
        if (!current)
          throw operationError(
            "write_already_committed",
            "原保存已完成，但服务后来已删除，请重新读取目录。",
            "reload"
          )
        return current
      },
    })
  }
  async saveConfiguration(configuration, revision, signal, commit) {
    const config = configurationToPi(configuration)
    const saved = await this.mutate((document) => {
      const old = document.mcpServers[configuration.name]
      if (
        !(!old
          ? revision === undefined
          : revision ===
            this.record(configuration.name, old, document).revision)
      )
        throw operationError(
          "mcp_revision_conflict",
          "MCP 配置已变化，请重新读取后保存。",
          "reload"
        )
      check(
        !Object.keys(document.mcpServers).some(
          (name) =>
            name !== configuration.name &&
            identity(name) === identity(configuration.name)
        ),
        "服务名称与现有服务冲突，横线和下划线视为相同名称。"
      )
      const next = (revision || 0) + 1
      document.mcpServers[configuration.name] = config
      document.moonRevisions[configuration.name] = {
        revision: next,
        hash: fingerprint(config),
      }
      const tested = this.tests.get(configuration.name)
      if (tested?.hash === fingerprint(config))
        document.moonDiscovery[configuration.name] = tested
      else if (
        document.moonDiscovery[configuration.name]?.hash !== fingerprint(config)
      )
        delete document.moonDiscovery[configuration.name]
      commit?.(document, next)
      return this.record(configuration.name, config, document)
    }, signal)
    return saved
  }
  async remove(name, revision, signal, operationRequestId) {
    return recordedWrite({
      store: this.receiptStore(),
      operation: "mcpRemove",
      targetId: name,
      input: { name, revision },
      requestId: operationRequestId,
      signal,
      action: (commit) =>
        this.removeConfiguration(name, revision, signal, commit),
      replay: () => null,
    })
  }
  async removeConfiguration(name, revision, signal, commit) {
    await this.mutate((document) => {
      if (
        !(
          document.mcpServers[name] &&
          revision ===
            this.record(name, document.mcpServers[name], document).revision
        )
      )
        throw operationError(
          "mcp_revision_conflict",
          "MCP 服务不存在或版本已变化，请重新读取。",
          "reload"
        )
      delete document.mcpServers[name]
      delete document.moonRevisions[name]
      delete document.moonDiscovery[name]
      commit?.(document, revision)
    }, signal)
    this.tests.delete(name)
    return null
  }
  async test(configuration, cwd, signal, projectRecord) {
    check(!this.closed, "MCP 服务已关闭。")
    signal?.throwIfAborted()
    const config = configurationToPi(configuration)
    try {
      cwd = await realpath(cwd || process.cwd())
      check((await stat(cwd)).isDirectory(), "测试工作目录不是目录。")
    } catch (error) {
      throw new Error("测试工作目录不存在或不可访问。", { cause: error })
    }
    signal?.throwIfAborted()
    const sdk = await import("@earendil-works/pi-mcp")
    signal?.throwIfAborted()
    check(!this.closed, "MCP 服务已关闭。")
    const { McpClient, McpAuthRequiredError } = sdk
    const client = ownClose(
      new McpClient({
        name: "moon-validation",
        version: "1.0.0",
        requestTimeoutMs: configuration.timeout * 1000,
      })
    )
    this.clients.add(client)
    const abort = () => {
      void client.close()
    }
    signal?.addEventListener("abort", abort, { once: true })
    let result
    try {
      const transport = createMcpTransport(
        sdk,
        { name: configuration.name, config },
        cwd
      )
      await client.connect(transport)
      signal?.throwIfAborted()
      const tools = await client.listTools({
        signal,
        timeoutMs: configuration.timeout * 1000,
      })
      const ids = mcpToolNames(configuration.name, tools)
      result = {
        state: "connected",
        error: "",
        tools: tools.map((tool, index) => ({
          name: tool.name,
          id: ids[index],
          description: tool.description || "",
          inputSchema: JSON.stringify(tool.inputSchema),
        })),
        testedAt: new Date().toISOString(),
      }
    } catch (error) {
      signal?.throwIfAborted()
      result = {
        state: isAuthError(error, McpAuthRequiredError)
          ? "needs-auth"
          : "failed",
        error: safeMcpError(error, config, McpAuthRequiredError),
        tools: [],
        testedAt: new Date().toISOString(),
      }
    } finally {
      signal?.removeEventListener("abort", abort)
      await client.close()
      this.clients.delete(client)
    }
    signal?.throwIfAborted()
    check(!this.closed, "MCP 服务已关闭。")
    if (projectRecord) {
      await this.mutate((document) => {
        document.moonProjectDiscovery ??= {}
        document.moonProjectDiscovery[projectRecord.cacheKey] = {
          hash: fingerprint(projectRecord.entry.config),
          result,
        }
      }, signal)
      return result
    }
    this.tests.set(configuration.name, { hash: fingerprint(config), result })
    await this.rememberDiscovery(configuration.name, config, result, signal)
    return result
  }
  async rememberDiscovery(name, config, result, signal) {
    // Persist only metadata for an exact saved configuration. Draft tests do not
    // create a server entry; a later save carries their verified tool catalog.
    const document = await this.document()
    if (fingerprint(document.mcpServers[name]) !== fingerprint(config)) return
    await this.mutate((current) => {
      if (fingerprint(current.mcpServers[name]) === fingerprint(config))
        current.moonDiscovery[name] = { hash: fingerprint(config), result }
    }, signal)
  }
  async listDefinitions() {
    const document = await this.document()
    return Object.values(document.moonDefinitions ?? {})
  }
  async saveDefinition(definition, signal) {
    const { name, command, args, url } = definition
    check(
      typeof command === "string" &&
        typeof url === "string" &&
        Array.isArray(args) &&
        args.every((arg) => typeof arg === "string"),
      "服务定义参数无效。"
    )
    check(
      /^[A-Za-z0-9_-]+$/.test(name) &&
        !["__proto__", "prototype", "constructor"].includes(name),
      "服务名称无效。"
    )
    check(Boolean(command.trim()) !== Boolean(url.trim()), "请指定命令或 URL。")
    if (url) {
      const address = new URL(url)
      check(
        ["http:", "https:"].includes(address.protocol) &&
          !address.username &&
          !address.password &&
          !address.search &&
          !address.hash &&
          !args.length,
        "服务地址不能包含凭据、查询参数或片段。"
      )
    }
    const { envRefs = {}, headerRefs = {}, expectedRevision } = definition
    for (const [field, refs] of [
      ["env", envRefs],
      ["headers", headerRefs],
    ]) {
      for (const [key, variable] of Object.entries(refs)) {
        check(
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(variable) &&
            !["__proto__", "constructor", "prototype"].includes(key),
          "请填写环境变量名称。"
        )
        check(
          field === "env"
            ? command && /^[a-z_][a-z0-9_]*$/i.test(key)
            : url && /^[a-z0-9-]+$/i.test(key),
          "凭据引用与当前传输不兼容。"
        )
      }
    }
    await this.mutate((document) => {
      document.moonDefinitions ??= {}
      const prior = document.moonDefinitions[name]
      const revision = prior ? (prior.revision ?? 1) : 0
      check(
        revision === (expectedRevision ?? 0),
        "定义已存在或版本变化，请重新读取。"
      )
      document.moonDefinitions[name] = {
        name,
        command,
        args,
        url,
        envRefs,
        headerRefs,
        revision: revision + 1,
      }
    }, signal)
    return name
  }
  async projectTrust(cwd, decision) {
    if (typeof decision !== "boolean")
      return (await this.verifyProjectMcpTrust(cwd)).trusted
    const context = requestContext()
    check(
      context.source === "local" && !context.legacyQueue,
      "仅本机可更改项目 MCP 信任。"
    )
    const canonical = await projectDirectory(cwd)
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const file = trustFile(this.directory)
    const release = await lockfile.lock(file, {
      realpath: false,
      retries: { retries: 30, minTimeout: 30, maxTimeout: 300 },
    })
    return withAcquiredLock(release, async (committed) => {
      const grants = await readGrants(this.directory)
      const { ProjectTrustStore } = await loadPiSdk()
      const store = new ProjectTrustStore(this.directory)
      if (decision) {
        const snapshot = await projectSnapshot(this.directory, canonical)
        check(!snapshot.loaded.errors.length, "MCP 配置无效，无法批准。")
        grants[canonical] = {
          fingerprint: snapshot.hash,
          approvedAt: new Date().toISOString(),
        }
      } else delete grants[canonical]
      // A partially completed update must never revive a previous approval.
      store.set(canonical, false)
      await replaceJson(file, grants)
      if (decision) store.set(canonical, true)
      committed()
      return decision
    })
  }
  async verifyProjectMcpTrust(cwd) {
    return verifyProjectMcpTrust(this.directory, cwd)
  }
  async effective(cwd) {
    if (!cwd)
      return {
        records: await this.list(),
        errors: [],
        autoEnableCodemode: true,
      }
    const canonical = await projectDirectory(cwd)
    const [{ inheritGlobal }, snapshot] = await Promise.all([
      readMoonProjectMeta(canonical),
      inspectProjectMcp(this.directory, canonical),
    ])
    // Only use the exact snapshot checked against the grant. Reloading global
    // alone restores original entries shadowed by unapproved project overrides.
    const loaded = snapshot.status.trusted
      ? snapshot.loaded
      : await loadPiMcpConfig({
          agentDir: this.directory,
          cwd: canonical,
          projectTrusted: false,
        })
    const document = await this.document()
    const records = []
    for (const entry of loaded.servers) {
      if (entry.scope === "global" && !entry.override) {
        if (!inheritGlobal.mcp) continue
        const raw = document.mcpServers[entry.name]
        if (raw)
          records.push({ ...this.record(entry.name, raw, document), entry })
        continue
      }
      const cacheKey = JSON.stringify([canonical, entry.source, entry.name])
      const stamp = document.moonProjectDiscovery?.[cacheKey]
      try {
        records.push({
          configuration: fromPi(entry.name, entry.config),
          source: entry.override || entry.source,
          entry,
          cacheKey,
          test:
            stamp?.hash === fingerprint(entry.config)
              ? stamp.result
              : undefined,
        })
      } catch {
        loaded.errors.push("该项目服务含 Moon 暂不支持的配置。")
      }
    }
    return {
      records,
      errors: [
        ...new Set([
          ...loaded.errors.map(() => "MCP 配置无效，请检查服务定义。"),
          ...(!snapshot.status.ok ? [snapshot.status.reason] : []),
        ]),
      ],
      autoEnableCodemode: loaded.autoEnableCodemode,
    }
  }
  async cleanupEvidence(cwd, name) {
    const records = (await this.effective(cwd)).records
    const item = records.find((row) => row.configuration.name === name)
    check(
      item?.entry?.scope === "project" && item.test?.state === "connected",
      "请先在本项目验证独立的 Pi 服务。"
    )
    const projectFile = join(await realpath(cwd), ".pi", "mcp.json")
    const [personal, target] = await Promise.all([
      stat(this.file, { bigint: true }),
      stat(projectFile, { bigint: true }),
    ])
    check(
      (await realpath(projectFile)) === projectFile &&
        !(personal.dev === target.dev && personal.ino === target.ino),
      "项目文件与个人文件须独立。"
    )
    const document = await this.document()
    check(Object.hasOwn(document.mcpServers, name), "个人配置中无同名项。")
    return {
      testedAt: item.test.testedAt,
      projectRevision: fingerprint(item.entry.config),
      personalRevision: this.record(name, document.mcpServers[name], document)
        .revision,
    }
  }
  async removeVerified(cwd, name, proof, token, signal) {
    await this.mutate(async (document) => {
      document.moonCleanupReceipts ??= {}
      if (document.moonCleanupReceipts[token]) return
      const actual = await this.cleanupEvidence(cwd, name)
      check(
        JSON.stringify(actual) === JSON.stringify(proof),
        "服务或验证记录已变化，请重新预览。"
      )
      delete document.mcpServers[name]
      delete document.moonRevisions[name]
      delete document.moonDiscovery[name]
      document.moonCleanupReceipts[token] = true
    }, signal)
    this.tests.delete(name)
  }
  async verifyProject(cwd, name, signal) {
    const effective = await this.effective(cwd)
    const item = effective.records.find(
      (row) => row.configuration.name === name && row.cacheKey
    )
    check(item, "请先信任项目并检查项目服务定义。")
    check(item.configuration.enabled, "此服务已停用。")
    return this.test(item.configuration, cwd, signal, item)
  }
  async sessionEntries(toolIds, cwd) {
    const { records, errors, autoEnableCodemode } = await this.effective(cwd)
    const selected = new Set(toolIds || [])
    const entries = records.map((record) => {
      const config =
        record.entry?.config ?? configurationToPi(record.configuration)
      const exposure = config.exposure ?? "codemode"
      // Deny by default, including unknown or newly announced tools. Pi's exact
      // toolExposure lookup keeps unselected tools unreachable in every path.
      const toolExposure = Object.fromEntries(
        (record.test?.tools || [])
          .filter((tool) => selected.has(tool.id))
          .map((tool) => [
            tool.name,
            config.toolExposure?.[tool.name] ?? exposure,
          ])
      )
      return {
        name: record.configuration.name,
        source: record.source,
        scope: record.entry?.scope ?? "global",
        config: {
          ...config,
          enabled:
            config.enabled !== false && Object.keys(toolExposure).length > 0,
          exposure: "hidden",
          toolExposure,
        },
      }
    })
    return {
      servers: entries,
      errors,
      autoEnableCodemode: autoEnableCodemode !== false,
      fingerprint: fingerprint([cwd, entries, errors, autoEnableCodemode]),
    }
  }
  async catalog(cwd) {
    const { records } = await this.effective(cwd)
    return records.flatMap((record) =>
      (record.test?.tools || []).map((tool) => ({
        id: tool.id,
        name: tool.name,
        description: tool.description,
        group: `MCP · ${record.configuration.name}`,
        detail: `${tool.description}\n\n参数\n${tool.inputSchema}\n\n来源：${record.source}\n最近验证：${record.test.testedAt}`,
        available:
          record.configuration.enabled &&
          record.test.state === "connected" &&
          record.configuration.exposure !== "hidden",
        unavailableReason: !record.configuration.enabled
          ? "服务已停用。"
          : record.configuration.exposure === "hidden"
            ? "服务暴露方式为隐藏。"
            : record.test.state !== "connected"
              ? record.test.error
              : "",
      }))
    )
  }
  async close({ strict = false } = {}) {
    this.closed = true
    await settleResources(
      [...this.clients].map((client) => client.close()),
      strict
    )
    this.clients.clear()
  }
}

const trustFile = (agentDir) => join(agentDir, "project-mcp-trust.json")

async function readGrants(agentDir) {
  try {
    const grants = JSON.parse(await readFile(trustFile(agentDir), "utf8"))
    check(
      grants && typeof grants === "object" && !Array.isArray(grants),
      "项目 MCP 授权记录损坏。"
    )
    return grants
  } catch (error) {
    if (error.code === "ENOENT") return {}
    throw error
  }
}

async function projectSnapshot(agentDir, canonical) {
  const loaded = await loadPiMcpConfig({
    agentDir,
    cwd: canonical,
    projectTrusted: true,
  })
  const entries = loaded.servers
    .filter((entry) => entry.scope === "project" || entry.override)
    .map(({ name, scope, source, override, config }) => ({
      name,
      scope,
      source,
      override,
      config,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return {
    loaded,
    hasProjectMcp: entries.some((entry) => entry.config.enabled !== false),
    hash: fingerprint({
      entries,
      autoEnableCodemode: loaded.autoEnableCodemode,
    }),
  }
}

async function inspectProjectMcp(agentDir, canonical) {
  const { loaded, hash, hasProjectMcp } = await projectSnapshot(
    agentDir,
    canonical
  )
  const valid = loaded.errors.length === 0
  const grant = (await readGrants(agentDir))[canonical]
  let trusted = false
  if (valid && grant?.fingerprint === hash) {
    const { ProjectTrustStore } = await loadPiSdk()
    trusted = new ProjectTrustStore(agentDir).get(canonical) === true
  }
  const ok = valid && (!hasProjectMcp || trusted)
  return {
    loaded,
    status: {
      ok,
      trusted,
      hasProjectMcp,
      fingerprint: valid ? hash : null,
      reason: !valid
        ? "MCP 配置无效，请检查服务定义。"
        : ok
          ? ""
          : "项目 MCP 配置未批准或已变更，请在 Moon 本机核验后重新信任。",
    },
  }
}

export async function verifyProjectMcpTrust(agentDir, cwd) {
  try {
    const canonical = await projectDirectory(cwd)
    return (await inspectProjectMcp(agentDir, canonical)).status
  } catch {
    return {
      ok: false,
      trusted: false,
      hasProjectMcp: false,
      fingerprint: null,
      reason: "无法核验项目目录、MCP 配置或本机授权记录。",
    }
  }
}

// Pi nestedCalls owns call identity, input and status but omits successful result
// content. Store only that missing view data through its public custom entries.
export function recordNestedMcpResult(pi, event, ctx, source) {
  if (!event.parentToolCallId || !event.toolName.startsWith("mcp__")) return
  for (const entry of [...ctx.sessionManager.getBranch()].reverse()) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue
    const index = (entry.message.content || []).findIndex(
      (part) =>
        part.type === "toolCall" && event.toolCallId.startsWith(`${part.id}/`)
    )
    if (index < 0) continue
    const text =
      (event.content || [])
        .map((part) =>
          part.type === "text"
            ? part.text
            : part.type === "image"
              ? "[工具返回图片，由 Pi 传入模型。]"
              : ""
        )
        .filter(Boolean)
        .join("\n") ||
      (event.structuredContent !== undefined
        ? JSON.stringify(event.structuredContent, null, 2)
        : "")
    pi.appendEntry("moon-mcp-result", {
      parentEntryId: entry.id,
      parentIndex: index,
      toolCallId: event.toolCallId,
      name: event.toolName,
      source,
      isError: event.isError,
      result:
        text.length > 100000
          ? `${text.slice(0, 100000)}\n[展示结果超出 100000 字符，已截断]`
          : text,
    })
    return
  }
}
export function mcpResultsIndex(branch) {
  return new Map(
    branch
      .filter(
        (entry) =>
          entry.type === "custom" && entry.customType === "moon-mcp-result"
      )
      .map((entry) => [
        JSON.stringify([
          entry.data?.parentEntryId,
          entry.data?.parentIndex,
          entry.data?.toolCallId,
        ]),
        entry.data,
      ])
  )
}
export function nestedMcpTools(result, data, call, sourceOf) {
  if (!result?.nestedCalls || !call) return []
  return (result.nestedCalls.calls || [])
    .filter((nested) => nested.name?.startsWith("mcp__"))
    .map((nested) => {
      const detail = data.get(
        JSON.stringify([call.entryId, call.index, nested.id])
      )
      return {
        id: nested.id,
        name: nested.name,
        source: detail?.source || sourceOf(nested.name) || "MCP",
        status:
          typeof detail?.isError === "boolean"
            ? detail.isError
              ? "failed"
              : "success"
            : nested.status === "ok"
              ? "success"
              : nested.status === "error"
                ? "failed"
                : "unknown",
        input:
          nested.arguments !== undefined
            ? JSON.stringify(nested.arguments, null, 2)
            : "Pi 未记录完整输入（超出记录限制）。",
        // An end verdict and its displayed result are independent facts. The
        // SDK's unfinished record was already started; it is not a not-run fact.
        result: typeof detail?.result === "string" ? detail.result : "",
        resultAvailability:
          typeof detail?.result === "string" ? "available" : "missing",
        ...(Number.isFinite(nested.durationMs)
          ? { durationMs: nested.durationMs }
          : {}),
      }
    })
}

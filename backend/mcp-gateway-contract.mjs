const object = (properties = {}, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const str = (description, extra = {}) => ({
  type: "string",
  description,
  ...extra,
})
const int = (description, minimum, maximum) => ({
  type: "integer",
  description,
  minimum,
  maximum,
})
const ref = (name) => ({ $ref: name })

export const mcpGatewaySchemas = {
  SharedToolDescriptor: object({
    name: str("带所属插件前缀的稳定工具名"),
    plugin: str("所属插件"),
    generation: int("当前应用代次", 0),
    description: str("工具说明及外部影响"),
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    annotations: {
      type: "object",
      properties: {},
      additionalProperties: { type: "boolean" },
    },
  }),
  McpGatewayStatus: object({
    enabled: { type: "boolean" },
    running: { type: "boolean" },
    url: str("仅 loopback 的 /mcp 地址"),
    port: int("配置端口", 1024, 65535),
    revision: int("配置版本", 0),
    selected: { type: "array", items: str("用户授权工具名"), maxItems: 128 },
    tools: { type: "array", items: ref("SharedToolDescriptor") },
    issue: str("监听错误"),
    logIssue: str("日志写入故障"),
    identity: object({
      actors: int("登记 actor 数", 0),
      credentials: int("凭据记录数（含撤销）", 0),
      valid: int("有效（未撤销）凭据数", 0),
    }),
    protocol: str("现代协议与 SDK 原生 legacy 传输支持"),
  }),
  RegisteredCredential: object({
    actorId: str("作者身份标识；轮换保持不变"),
    displayName: str("登记时显示名"),
    kind: str("agent 为专属 Agent 凭据，legacy 为旧共享凭据"),
    credentialId: str("本次接入凭据标识；轮换后变化"),
    createdAt: str("登记时间"),
    revokedAt: str("撤销时间；空字符串未撤销"),
    valid: { type: "boolean", description: "是否有效（未撤销）" },
  }),
  McpGatewayRegistrationResult: object({
    actorId: str("作者身份标识"),
    displayName: str("登记显示名"),
    credentialId: str("凭据标识"),
    token: str("仅本次响应显示的接入 token"),
    revision: int("登记表版本", 0),
  }),
  McpGatewayCredentialsResult: object({
    credentials: {
      type: "array",
      items: ref("RegisteredCredential"),
      maxItems: 256,
    },
  }),
  McpGatewayRevealResult: object({
    token: str(
      "仅本机显式读取的私密 token；专有 Agent 凭据只在登记/轮换响应显示一次"
    ),
  }),
}

const op = (title, method, args, request, response, effect, example = {}) => ({
  module: "Moon MCP 出口",
  method,
  args,
  request,
  response,
  title,
  input: Object.keys(request.properties || {}),
  result: response.$ref || "object",
  condition: "仅本机设置页可管理；token 与普通配置分开保存。",
  errors: "端口占用、配置版本冲突、存储故障或已停止；不会静默改用随机端口。",
  effect,
  example,
})

export const mcpGatewayOperations = {
  mcpGatewayStatus: op(
    "读取本机 MCP 服务与共享目录",
    "mcpGateway.status",
    ["$signal"],
    object(),
    ref("McpGatewayStatus"),
    "读取当前地址、授权和宿主目录，不返回 token。"
  ),
  mcpGatewaySetEnabled: op(
    "启停本机 MCP 服务网关",
    "mcpGateway.setEnabled",
    ["enabled", "revision", "$signal"],
    object({
      enabled: { type: "boolean" },
      revision: int("读取时配置版本", 0),
    }),
    ref("McpGatewayStatus"),
    "开启或停止本机 127.0.0.1 MCP 服务监听。"
  ),
  mcpGatewaySave: op(
    "保存 MCP 网关端口与共享工具",
    "mcpGateway.save",
    ["$input", "$signal"],
    object({
      revision: int("读取时配置版本", 0),
      port: int("固定监听端口", 1024, 65535),
      selected: {
        type: "array",
        items: str("授权工具名", {
          pattern: "^[a-z][a-z0-9-]{0,63}__[a-z][a-z0-9_]{0,47}$",
        }),
        maxItems: 128,
      },
    }),
    ref("McpGatewayStatus"),
    "保存授权；移除立即拒绝缓存调用并取消在途执行。端口变更先确认新监听可用。",
    { revision: 0, port: 19826, selected: [] }
  ),
  mcpGatewayReveal: op(
    "显示旧共享凭据 token",
    "mcpGateway.reveal",
    ["$signal"],
    object(),
    ref("McpGatewayRevealResult"),
    "读取旧共享凭据 token，页面按用户操作显示或复制，不写入普通配置和日志。"
  ),
  mcpGatewayRegister: op(
    "登记 Agent 专属凭据",
    "mcpGateway.register",
    ["$input", "$signal"],
    object({ displayName: str("Agent 显示名", { maxLength: 64 }) }),
    ref("McpGatewayRegistrationResult"),
    "新建稳定 actor 与初始凭据；token 仅本次响应可见。有效凭据达上限时明确拒绝。",
    { displayName: "审阅 Agent A" }
  ),
  mcpGatewayRotate: op(
    "轮换 Agent 凭据",
    "mcpGateway.rotate",
    ["$input", "$signal"],
    object({ actorId: str("作者身份标识", { minLength: 1 }) }),
    ref("McpGatewayRegistrationResult"),
    "撤销该 actor 当前有效凭据并签发新凭据；actorId 不变，历史归属不改写，不迁移既有 session。"
  ),
  mcpGatewayRevoke: op(
    "撤销凭据",
    "mcpGateway.revoke",
    ["$input", "$signal"],
    object({ credentialId: str("凭据标识", { minLength: 1 }) }),
    ref("McpGatewayStatus"),
    "撤销立即生效于后续认证与会话归属校验，并关闭该凭据的有状态 session；已接受操作按真实生命周期收尾。"
  ),
  mcpGatewayCredentials: op(
    "读取凭据登记表",
    "mcpGateway.credentials",
    ["$signal"],
    object(),
    ref("McpGatewayCredentialsResult"),
    "列出 actor 与凭据（含已撤销），不返回 token。"
  ),
  mcpGatewayReset: op(
    "轮换旧共享凭据",
    "mcpGateway.reset",
    ["$input", "$signal"],
    object({ revision: int("读取时配置版本", 0) }),
    ref("McpGatewayStatus"),
    "使旧共享凭据 token 失效并签发新 token，关闭其协议连接与在途调用；不迁移既有 session。",
    { revision: 0 }
  ),
}

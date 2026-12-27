export const maxSelectedTools = 256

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
  SharedToolDescriptor: object(
    {
      name: str("带所属插件前缀的稳定工具名"),
      plugin: str("所属插件"),
      generation: int("当前应用代次", 0),
      description: str("工具说明及外部影响"),
      available: { type: "boolean" },
      capabilities: { type: "array", items: str("所属插件声明的能力") },
      resourceKinds: { type: "array", items: str("所属插件提供的资源类型") },
      commands: {
        type: "array",
        items: object({
          name: str("操作名"),
          description: str("操作说明"),
          effect: str("读写范围"),
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: true,
          },
        }),
      },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: true,
      },
      annotations: {
        type: "object",
        properties: {},
        additionalProperties: { type: "boolean" },
      },
    },
    [
      "name",
      "plugin",
      "generation",
      "description",
      "available",
      "commands",
      "inputSchema",
      "annotations",
    ]
  ),
  McpGatewayStatus: object({
    enabled: { type: "boolean" },
    running: { type: "boolean" },
    url: str("仅 loopback 的 /mcp 地址"),
    port: int("配置端口", 1024, 65535),
    revision: int("配置版本", 0),
    selected: {
      type: "array",
      items: str("用户授权工具名"),
      maxItems: maxSelectedTools,
    },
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
    kind: str("agent 为专属 Agent 凭据"),
    credentialId: str("本次接入凭据标识；轮换后变化"),
    createdAt: str("登记时间"),
    revokedAt: str("撤销时间；空字符串未撤销"),
    valid: { type: "boolean", description: "是否有效（未撤销）" },
  }),
  McpGatewayRegistrationResult: object({
    actorId: str("作者身份标识"),
    displayName: str("登记显示名"),
    credentialId: str("凭据标识"),
    token: str("当前有效的 Agent 接入 Token"),
    revision: int("登记表版本", 0),
  }),
  McpGatewayCredentialsResult: object({
    credentials: {
      type: "array",
      items: ref("RegisteredCredential"),
      maxItems: 256,
    },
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
  condition: "仅本机设置页可管理；有效 Token 明文保存在独立的凭据登记表中。",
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
        maxItems: maxSelectedTools,
      },
    }),
    ref("McpGatewayStatus"),
    "保存授权；移除立即拒绝缓存调用并仅取消对应工具的在途执行，已执行的写入不会回滚。端口变更先确认新监听可用。",
    { revision: 0, port: 19826, selected: [] }
  ),
  mcpGatewayReveal: op(
    "查看指定 Agent 的有效凭据",
    "mcpGateway.reveal",
    ["$input", "$signal"],
    object({
      actorId: str("作者身份标识", { minLength: 1 }),
      credentialId: str("当前凭据标识", { minLength: 1 }),
    }),
    ref("McpGatewayRegistrationResult"),
    "仅本机显式读取匹配的有效 Token，不改变凭据。已轮换或已撤销时拒绝读取。"
  ),
  mcpGatewayRegister: op(
    "登记 Agent 专属凭据",
    "mcpGateway.register",
    ["$input", "$signal"],
    object({ displayName: str("Agent 显示名", { maxLength: 64 }) }),
    ref("McpGatewayRegistrationResult"),
    "新建稳定 actor 与初始凭据；本机可按凭据标识再次查看 Token。有效凭据达上限时明确拒绝。",
    { displayName: "审阅 Agent A" }
  ),
  mcpGatewayRotate: op(
    "轮换 Agent 凭据",
    "mcpGateway.rotate",
    ["$input", "$signal"],
    object({
      actorId: str("作者身份标识", { minLength: 1 }),
      credentialId: str("待轮换的有效凭据标识", { minLength: 1 }),
    }),
    ref("McpGatewayRegistrationResult"),
    "仅当该凭据仍属于该 actor 且有效时撤销并签发新凭据；actorId 不变，历史归属不改写，不迁移既有 session。"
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
}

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
const bool = (description) => ({ type: "boolean", description })
const num = (description, extra = {}) => ({
  type: "integer",
  description,
  ...extra,
})
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] })
const ref = (name) => ({ $ref: name })

const text = { type: "string", maxLength: 4096 }
const token = { type: "string", pattern: "^[a-f0-9-]{36}$" }

export const remoteAccessSchemas = {
  RemoteAccessConnection: object({
    online: bool("与 evework 控制通道在线"),
    issue: str("当前连接说明"),
    clients: num("已信任的在线设备数，按设备去重"),
    pending: num("在线等待确认的设备数"),
    url: str("在线时的 Moon 连接链接；离线为空，包含访问能力"),
  }),
  RemoteAccessStatus: object({
    enabled: bool("是否启用远程访问"),
    startupFailed: bool("当前配置已启用但本机服务未能启动"),
    origin: str("evework 网页入口地址"),
    revision: num("配置版本", { minimum: 0 }),
    online: bool("与 evework 控制通道在线"),
    issue: str("当前连接说明"),
    clients: num("已信任的在线设备数，按设备去重"),
    pending: num("在线等待确认的设备数"),
    url: str("在线时的 Moon 连接链接；离线为空，包含访问能力"),
  }),
  RemoteAccessDeviceList: object({
    items: {
      type: "array",
      items: object({
        id: str("客户端公钥标识(base64url)"),
        state: str("trusted=已信任;pending=待本机确认", {
          enum: ["trusted", "pending"],
        }),
        online: bool("当前是否在线"),
      }),
    },
  }),
  RemoteAccessTunnelStatus: object({
    revision: num("隧道配置版本", { minimum: 0 }),
    online: bool("隧道长连接是否在线"),
    issue: str("当前隧道状态说明"),
    mcp: object({
      name: str("固定服务标识 mcp"),
      enabled: bool("是否通过云端共享场端 MCP"),
      blocked: bool("当前分享是否已被云端管理员停用"),
      targetUrl: str("本地 MCP 网关地址"),
      publicUrl: str("云端 MCP 代理地址；离线或未配置入口时为空"),
      gatewayRunning: bool("本地入站 MCP 服务当前是否正在运行"),
    }),
    mounts: {
      type: "array",
      items: object({
        name: str("挂载标识"),
        targetUrl: str("本地回环 HTTP 地址"),
        enabled: bool("是否启用挂载"),
        blocked: bool("当前分享是否已被云端管理员停用"),
        accessToken: str("访问密钥，留空表示公开访问"),
        hasAccessToken: bool("是否配置访问令牌"),
        description: str("服务说明"),
        publicUrl: str("分享地址（不含密钥）"),
        shareUrl: str("包含可选访问密钥的直达地址"),
      }),
    },
  }),
}

const op = (title, method, args, request, response, effect, example = {}) => ({
  module: "远程访问",
  method,
  args,
  request,
  response,
  title,
  input: Object.keys(request.properties || {}),
  result: response.$ref || "object",
  condition: "远程访问服务已就绪。",
  errors: "实际连接、目录、归属或上传状态失败会明确返回。",
  effect,
  example,
})

export const remoteAccessOperations = {
  remoteAccessStatus: op(
    "读取远程访问配置与连接状态",
    "remoteAccess.status",
    ["$signal"],
    object(),
    ref("RemoteAccessStatus"),
    "读取当前启用状态、evework origin 与在线连接状态。"
  ),
  remoteAccessConfigure: op(
    "更新远程访问配置",
    "remoteAccess.configure",
    ["$input"],
    object(
      {
        revision: num("配置版本", { minimum: 0 }),
        enabled: bool("是否启用"),
        origin: str("evework 网页入口地址", { maxLength: 512 }),
      },
      ["revision"]
    ),
    ref("RemoteAccessStatus"),
    "保存启用状态与网页入口地址，并按需启停远程通道。"
  ),
  remoteAccessConnection: op(
    "读取远程连接",
    "remoteAccess.connection",
    ["$signal"],
    object(),
    ref("RemoteAccessConnection"),
    "只读控制通道、客户端数和连接链接。"
  ),
  remoteAccessReset: op(
    "重置远程连接身份",
    "remoteAccess.reset",
    ["$signal"],
    object(),
    ref("RemoteAccessConnection"),
    "保存新身份、断开原客户端并重新连接，设备允许表同时清空。"
  ),
  remoteAccessClients: op(
    "读取设备信任列表",
    "remoteAccess.clients",
    ["$signal"],
    object(),
    ref("RemoteAccessDeviceList"),
    "只读已信任与待确认设备。"
  ),
  remoteAccessTrust: op(
    "信任待确认设备",
    "remoteAccess.trust",
    ["id", "$signal"],
    object({ id: str("客户端公钥标识", { minLength: 43, maxLength: 43 }) }),
    ref("RemoteAccessDeviceList"),
    "仅允许将仍在线的待确认设备写入持久允许表。"
  ),
  remoteAccessForget: op(
    "移除已信任设备",
    "remoteAccess.forget",
    ["id", "$signal"],
    object({ id: str("客户端公钥标识", { minLength: 43, maxLength: 43 }) }),
    ref("RemoteAccessDeviceList"),
    "从允许表移除并断开其在线连接。"
  ),
  remoteAccessDirectories: op(
    "浏览主机目录",
    "remoteAccess.directories",
    ["path", "$signal"],
    object({ path: text }),
    object({
      path: str("解析后的绝对目录；根列表为空"),
      parent: str("父目录；根列表为空"),
      entries: {
        type: "array",
        items: object({ name: str("目录名称"), path: str("目录绝对路径") }),
      },
      truncated: bool("最多1000项，是否截断"),
    }),
    "只读实际一层目录；空 path 列出可访问磁盘根。",
    { path: "" }
  ),
  remoteAccessUploadReservations: op(
    "读取未完成接收占位",
    "remoteAccess.uploadReservations",
    ["$signal"],
    object(),
    object({
      items: {
        type: "array",
        items: object({
          token: str("原接收记录标识"),
          version: str("本次列表观察身份，用于主动取消占位"),
          name: str("文件名或归属损坏说明"),
          bytes: nullable(num("声明的文件字节数")),
          offset: nullable(num("已接收字节位置")),
          uncertain: bool("记录损坏或已有准备/采用状态需核对"),
        }),
      },
      more: bool("超过最多100条"),
    }),
    "读取未完成接收及观察身份，不删除副本。"
  ),
  remoteAccessUploadIsolate: op(
    "取消原接收占位",
    "remoteAccess.uploadIsolate",
    ["$input", "$signal"],
    object({ token, version: token }),
    object({
      isolated: bool("占位已取消"),
      retained: bool("原文件副本和归属记录保留"),
    }),
    "核对本次列表身份后保存隔离标记，只释放接收配额，保留原副本。",
    { token: "token-uuid", version: "version-uuid" }
  ),
  remoteAccessUploadStart: op(
    "开始文件接收",
    "remoteAccess.uploadStart",
    ["$input", "$signal"],
    object({
      sessionId: text,
      cwd: text,
      name: text,
      mimeType: text,
      bytes: { type: "integer", minimum: 0, maximum: 8 * 1024 * 1024 },
    }),
    object({
      token: str("接收稳定标识"),
      offset: num("当前字节位置，初始为0"),
    }),
    "创建当前客户端拥有的文件接收记录及空文件。",
    {
      sessionId: "session-id",
      cwd: "H:/workspace",
      name: "notes.txt",
      mimeType: "text/plain",
      bytes: 100,
    }
  ),
  remoteAccessUploadChunk: op(
    "接收字节窗口",
    "remoteAccess.uploadChunk",
    ["$input", "$signal"],
    object({
      token,
      offset: { type: "integer", minimum: 0, maximum: 8 * 1024 * 1024 },
      data: { type: "string", maxLength: Math.ceil((2 * 1024 * 1024) / 3) * 4 },
    }),
    object({ offset: num("提交后的下一字节位置") }),
    "按原 offset 写入最多2MiB字节窗口并保存接收位置。",
    { token: "token-uuid", offset: 0, data: "SGVsbG8=" }
  ),
  remoteAccessUploadFinish: op(
    "完成接收并准备材料",
    "remoteAccess.uploadFinish",
    ["$input", "$signal"],
    object({ token }),
    object({ material: ref("MaterialReference") }),
    "完整接收后准备原材料缓存记录，返回同一材料。",
    { token: "token-uuid" }
  ),
  remoteAccessUploadStatus: op(
    "核对原接收状态",
    "remoteAccess.uploadStatus",
    ["$input", "$signal"],
    object({ token }),
    object({
      offset: num("已持久化的接收位置"),
      phase: str("receiving / prepared / discarded 等实际接收阶段"),
      material: nullable(ref("MaterialReference")),
    }),
    "只读原接收记录。",
    { token: "token-uuid" }
  ),
  remoteAccessUploadDiscard: op(
    "丢弃尚未采用的接收",
    "remoteAccess.uploadDiscard",
    ["$input", "$signal"],
    object({ token }),
    object({
      removed: bool("未采用的副本已移除"),
      retained: bool("已采用或结果未确认，副本仍保留"),
    }),
    "核对采用回执，只清理当前接收的未采用文件及材料缓存。",
    { token: "token-uuid" }
  ),
  remoteAccessTunnelStatus: op(
    "读取本地服务隧道状态",
    "remoteAccess.tunnelStatus",
    [],
    object(),
    ref("RemoteAccessTunnelStatus"),
    "读取场端 MCP 共享状态与自定义本地服务挂载列表。"
  ),
  remoteAccessTunnelConfigureMcp: op(
    "切换场端 MCP 云端共享",
    "remoteAccess.tunnelConfigureMcp",
    ["$input"],
    object({
      revision: num("隧道配置版本", { minimum: 0 }),
      enabled: bool("是否启用"),
    }),
    ref("RemoteAccessTunnelStatus"),
    "启停通过云端中继暴露的场端 MCP 服务。"
  ),
  remoteAccessTunnelSaveMount: op(
    "保存本地服务挂载",
    "remoteAccess.tunnelSaveMount",
    ["$input"],
    object(
      {
        revision: num("隧道配置版本", { minimum: 0 }),
        name: str("服务标识（小写字母、数字、短横线）", { maxLength: 32 }),
        targetUrl: str("本地回环 HTTP 地址", { maxLength: 512 }),
        enabled: bool("是否启用"),
        accessToken: str("挂载访问密钥", { maxLength: 512 }),
        description: str("服务说明", { maxLength: 120 }),
      },
      ["revision", "name", "targetUrl"]
    ),
    ref("RemoteAccessTunnelStatus"),
    "新增或更新本地网络服务挂载并同步到云端隧道。"
  ),
  remoteAccessTunnelRemoveMount: op(
    "移除本地服务挂载",
    "remoteAccess.tunnelRemoveMount",
    ["$input"],
    object({
      revision: num("隧道配置版本", { minimum: 0 }),
      name: str("服务标识", { maxLength: 32 }),
    }),
    ref("RemoteAccessTunnelStatus"),
    "移除指定的本地服务挂载并更新云端隧道。"
  ),
}

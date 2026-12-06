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
const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum })
const ref = (name) => ({ $ref: name })

export const logsSchemas = {
  LogEntry: object(
    {
      id: str("记录标识"),
      time: str("ISO时间"),
      source: str("mcp接入或tool调用"),
      plugin: str("所属插件"),
      tool: str("工具名"),
      status: str("started/succeeded/failed/cancelled/rejected 或服务事件"),
      durationMs: { anyOf: [integer(0), { type: "null" }] },
      callId: str("开始与结束共用调用ID"),
      client: str("客户端自报名称；缺少或不合格式为未提供，不代表认证身份"),
      input: str("明确安全摘要或字段类型长度"),
      result: str("明确安全摘要或字段类型长度"),
      error: str("安全分类说明，不存原始错误"),
      actorId: str("认证作者标识", { maxLength: 128 }),
      credentialId: str("凭据记录标识，不含凭据", { maxLength: 128 }),
    },
    [
      "id",
      "time",
      "source",
      "plugin",
      "tool",
      "status",
      "durationMs",
      "callId",
      "client",
      "input",
      "result",
      "error",
    ]
  ),
  LogPage: object({
    entries: { type: "array", items: ref("LogEntry") },
    total: integer(0),
    offset: integer(0),
    limit: integer(1, 100),
    issue: str("日志持久化故障"),
    retention: object({
      days: integer(1),
      maxEntries: integer(1),
      maxBytes: integer(1),
    }),
  }),
  LogDetailResult: object({
    entry: ref("LogEntry"),
    issue: str("日志故障"),
  }),
  TransportLogRecord: object(
    {
      schemaVersion: integer(1),
      timestamp: str("ISO时间", { maxLength: 32 }),
      level: str("debug/info/warn/error", { maxLength: 8 }),
      process: str("写入进程标识", { maxLength: 80 }),
      module: str("来源模块", { maxLength: 64 }),
      event: str("事件或操作名", { maxLength: 200 }),
      traceId: str("链路追踪ID", { maxLength: 128 }),
      operationId: str("操作ID", { maxLength: 64 }),
      durationMs: {
        anyOf: [integer(0), { type: "null" }],
        description: "耗时毫秒；缺失表示未记录",
      },
      outcome: str("committed/rejected/unknown 或空", { maxLength: 16 }),
      repeated: integer(1),
      error: {
        type: "object",
        description: "脱敏错误摘要；缺失表示无错误关联",
        properties: {
          code: str("错误码", { maxLength: 64 }),
          errorId: str("错误标识", { maxLength: 8 }),
          cause: str("脱敏摘要", { maxLength: 400 }),
          frames: str("脱敏调用位置，不含异常首行", { maxLength: 1600 }),
        },
        required: ["code", "errorId", "cause"],
        additionalProperties: false,
      },
    },
    [
      "schemaVersion",
      "timestamp",
      "level",
      "process",
      "module",
      "event",
      "traceId",
      "operationId",
      "outcome",
    ]
  ),
  TransportLogPage: object({
    records: { type: "array", items: ref("TransportLogRecord") },
    dropped: integer(0),
    queued: integer(0),
    issue: str("日志持久化故障"),
  }),
}

export const logsOperations = {
  logsQuery: {
    module: "运行日志",
    method: "coreLogs.query",
    args: ["$input", "$signal"],
    request: object(
      {
        from: str("开始ISO时间", { maxLength: 32 }),
        to: str("结束ISO时间", { maxLength: 32 }),
        plugin: str("插件精确名称", { maxLength: 64 }),
        tool: str("工具精确名称", { maxLength: 128 }),
        status: str("状态精确名称", { maxLength: 32 }),
        offset: integer(0, 1000000),
        limit: integer(1, 100),
      },
      []
    ),
    response: ref("LogPage"),
    title: "分页筛选 MCP 与工具日志",
    input: ["from?", "to?", "plugin?", "tool?", "status?", "offset?", "limit?"],
    result: "LogPage",
    condition: "仅本机查询；时间使用 ISO 字符串，offset 从 0 开始。",
    errors: "日志文件读取失败、记录过期或输入校验失败；不返回原始调用载荷。",
    effect: "只查询宿主持久日志，不修改日志内容。",
    example: {},
  },
  logsDetail: {
    module: "运行日志",
    method: "coreLogs.detail",
    args: ["id", "$signal"],
    request: object({ id: str("日志ID", { maxLength: 64 }) }),
    response: ref("LogDetailResult"),
    title: "读取日志详情",
    input: ["id"],
    result: "LogDetailResult",
    condition: "提供有效日志记录 ID。",
    errors: "日志记录不存在或日志文件读取失败。",
    effect: "只读取单条脱敏日志详情。",
    example: { id: "record-id" },
  },
  logsOperationQuery: {
    module: "运行日志",
    method: "coreLogs.operationQuery",
    args: ["$input", "$signal"],
    request: object(
      {
        traceId: str("按 traceId 精确过滤，空为不过滤", { maxLength: 128 }),
        module: str("来源模块", { maxLength: 64 }),
        errorId: str("错误标识", { maxLength: 8 }),
        from: str("开始ISO时间", { maxLength: 32 }),
        to: str("结束ISO时间", { maxLength: 32 }),
        level: str("按级别过滤（debug/info/warn/error），空为不过滤", {
          maxLength: 8,
        }),
        limit: integer(1, 500),
      },
      []
    ),
    response: ref("TransportLogPage"),
    title: "查询传输终态日志",
    input: [
      "traceId?",
      "module?",
      "errorId?",
      "from?",
      "to?",
      "level?",
      "limit?",
    ],
    result: "TransportLogPage",
    condition: "仅本机查询；返回脱敏诊断日志。",
    errors: "日志文件读取失败或输入校验失败。",
    effect: "只查询 Node/Rust 传输终态诊断日志。",
    example: { traceId: "", level: "error", limit: 50 },
  },
}

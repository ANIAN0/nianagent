const string = (maxLength, minLength = 1) => ({
  type: "string",
  minLength,
  maxLength,
})
const choice = (...values) => ({ type: "string", enum: values })
const integer = (minimum = 1) => ({ type: "integer", minimum })
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] })
const ref = ($ref) => ({ $ref })
const array = (items, maxItems) => ({ type: "array", items, maxItems })
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const id = { ...string(128), pattern: "^[a-zA-Z0-9_-]+$" }
const time = { ...string(5), pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }
const date = { ...string(10), pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }
const instant = {
  ...string(24),
  pattern:
    "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$",
}
const timeZone = string(100)
const state = choice("active", "paused", "ended")
const runStatus = choice(
  "preparing",
  "running",
  "waiting",
  "completed",
  "failed",
  "interrupted",
  "unknown",
  "skipped"
)
const operation = choice(
  "scheduleCreate",
  "scheduleUpdate",
  "scheduleSetPaused",
  "scheduleRunNow",
  "scheduleRemove"
)
const definition = {
  name: string(120),
  prompt: string(100000),
  workspaceId: id,
  connectionId: string(100),
  modelId: string(300),
  thinking: choice("off", "minimal", "low", "medium", "high", "xhigh", "max"),
  permissionMode: choice("read-only", "workspace"),
  timing: ref("ScheduleTiming"),
}
const summary = {
  id,
  revision: integer(),
  name: definition.name,
  workspaceId: id,
  state,
  timing: definition.timing,
  nextRunAt: nullable(instant),
  lastRunStatus: nullable(runStatus),
  createdAt: instant,
  updatedAt: instant,
}
const run = {
  id,
  taskId: id,
  taskRevision: integer(),
  trigger: choice("manual", "scheduled", "catchup"),
  scheduledAt: nullable(instant),
  startedAt: instant,
  finishedAt: nullable(instant),
  status: runStatus,
  issue: ref("OperationIssue"),
  sessionId: id,
  clientRequestId: id,
  conversationRunId: id,
  sessionAvailable: { type: "boolean" },
}
const runResult = object({ runId: id })
const removeResult = object({ id, removed: { type: "boolean" } })
const paging = { limit: integer(), cursor: id }
const revisionWrite = { id, expectedRevision: integer(), requestId: id }

export const scheduleSchemas = {
  ScheduleTiming: {
    anyOf: [
      object({ kind: choice("at"), date, time, timeZone }),
      object({ kind: choice("every"), minutes: integer() }),
      object({ kind: choice("daily"), time, timeZone }),
      object({
        kind: choice("weekly"),
        time,
        timeZone,
        weekdays: array(integer(), 7),
      }),
      object({ kind: choice("cron"), expression: string(160), timeZone }),
    ],
  },
  ScheduleDefinition: object(definition),
  ScheduleSummary: object(summary),
  ScheduleTask: object({ ...summary, ...definition }),
  ScheduleRun: object(run, [
    "id",
    "taskId",
    "taskRevision",
    "trigger",
    "scheduledAt",
    "startedAt",
    "finishedAt",
    "status",
  ]),
  ScheduleReceipt: {
    anyOf: [
      object({ state: choice("unknown"), operation, requestId: id }),
      object({
        state: choice("rejected"),
        operation,
        requestId: id,
        issue: ref("OperationIssue"),
      }),
      object({
        state: choice("committed"),
        operation,
        requestId: id,
        result: { anyOf: [ref("ScheduleTask"), runResult, removeResult] },
      }),
    ],
  },
}

function operationDefinition(
  method,
  title,
  request,
  response,
  example,
  effect,
  recovery = "reload"
) {
  return {
    module: "定时任务",
    method: `schedules.${method}`,
    args: [...Object.keys(request.properties), "$signal"],
    request,
    response,
    title,
    input: Object.keys(request.properties),
    result: title,
    effect,
    condition: "使用当前 Moon 桌面数据集。",
    errors:
      "参数或排期无效、修订冲突、任务或运行依赖失效、任务或宿主忙、存储不可用。",
    example,
    transportRecovery: recovery,
  }
}
const exampleTiming = {
  kind: "daily",
  time: "09:00",
  timeZone: "Asia/Shanghai",
}
const exampleWrite = {
  id: "sample-task",
  expectedRevision: 1,
  requestId: "sample-request",
}
const exampleDefinition = {
  name: "每日摘要",
  prompt: "总结工作区最近的变更。",
  workspaceId: "sample-workspace",
  connectionId: "sample-connection",
  modelId: "sample-model",
  thinking: "off",
  permissionMode: "read-only",
  timing: exampleTiming,
}

export const scheduleOperations = {
  scheduleList: operationDefinition(
    "list",
    "读取任务列表",
    object({ state, query: string(120, 0), ...paging }, []),
    object(
      {
        items: array(ref("ScheduleSummary")),
        nextCursor: nullable(id),
        runtimeIssue: ref("OperationIssue"),
      },
      ["items", "nextCursor"]
    ),
    {},
    "分页读取任务摘要。"
  ),
  scheduleRead: operationDefinition(
    "get",
    "读取任务详情",
    object({ id }),
    ref("ScheduleTask"),
    { id: "sample-task" },
    "读取任务及当前排期。"
  ),
  schedulePreview: operationDefinition(
    "preview",
    "预览下次触发",
    object({ timing: ref("ScheduleTiming") }),
    object({ nextRunAt: instant, timeZone }, ["nextRunAt"]),
    { timing: exampleTiming },
    "根据宿主时钟验证时间规则。"
  ),
  scheduleCreate: operationDefinition(
    "create",
    "创建定时任务",
    object({
      requestId: id,
      definition: ref("ScheduleDefinition"),
      state: choice("active", "paused"),
    }),
    ref("ScheduleTask"),
    {
      requestId: "sample-request",
      definition: exampleDefinition,
      state: "active",
    },
    "保存任务和原请求回执。",
    "check"
  ),
  scheduleUpdate: operationDefinition(
    "update",
    "编辑定时任务",
    object({ ...revisionWrite, patch: object(definition, []) }),
    ref("ScheduleTask"),
    { ...exampleWrite, patch: { name: "新名称" } },
    "按修订修改任务。",
    "check"
  ),
  scheduleSetPaused: operationDefinition(
    "setPaused",
    "暂停或恢复定时任务",
    object({ ...revisionWrite, paused: { type: "boolean" } }),
    ref("ScheduleTask"),
    { ...exampleWrite, paused: true },
    "变更后续排期，运行中的会话由会话入口控制。",
    "check"
  ),
  scheduleRunNow: operationDefinition(
    "runNow",
    "立即运行定时任务",
    object(revisionWrite),
    runResult,
    exampleWrite,
    "接纳独立运行，返回可从历史核对的运行标识。",
    "check"
  ),
  scheduleRuns: operationDefinition(
    "runs",
    "读取任务运行历史",
    object({ id, ...paging }, ["id"]),
    object({ items: array(ref("ScheduleRun")), nextCursor: nullable(id) }),
    { id: "sample-task" },
    "按认领提交顺序倒序读取。"
  ),
  scheduleRemove: operationDefinition(
    "remove",
    "删除定时任务",
    object(revisionWrite),
    removeResult,
    exampleWrite,
    "移除任务及运行索引，保留生成的会话和写回执。",
    "check"
  ),
  scheduleReceiptRead: operationDefinition(
    "receipt",
    "核对定时任务写回执",
    object({ operation, requestId: id }),
    ref("ScheduleReceipt"),
    { operation: "scheduleRunNow", requestId: "sample-request" },
    "只读核对原请求，不重发。"
  ),
}

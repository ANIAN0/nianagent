// Moon owns delegation and its durable index. ConversationService owns execution and receipts.
import { operations as scheduleOperations } from "./contract.mjs"
import {
  assertSchema,
  schemas as scheduleSchemas,
  identity,
} from "./schema.mjs"
import { operationError } from "./operation-issue.mjs"
import { assertLocalPath } from "./local-path.mjs"
import { requestContext, withRequestContext } from "./request-context.mjs"
import { createHash, randomUUID } from "node:crypto"
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models"
import { readFileSync } from "node:fs"
import { realpath, stat, mkdir } from "node:fs/promises"
import { basename, join, resolve, isAbsolute } from "node:path"
import { createResourceRef, isResourceRef } from "@moon/plugin-sdk/resource-ref"
import { replaceJson } from "./atomic-file.mjs"
import {
  canOrchestrate,
  requireOrchestrator,
  authorizeProjectExecution,
  intersectPermissionMode,
  readMoonProjectMeta,
  assertProjectWorkspace,
  withinProject,
} from "./project-authorization.mjs"

export const ORCHESTRATOR_EXTENSION_NAME = "moon-project-orchestrator"
export const ORCHESTRATOR_EXTENSION_ORIGIN = `<inline:${ORCHESTRATOR_EXTENSION_NAME}>`

const DEFAULT_MAX_CONCURRENT_RUNS = 3
const SYNC_POLL_MS = 350
const MAX_PERSISTED_RUNS = 200

const ORCHESTRATOR_TOOL_POLICIES = Object.freeze({
  projects_list: {
    effect: "read",
    readOnly: true,
    destructive: false,
    idempotent: true,
    source: "Moon 项目编排",
  },
  project_run: {
    effect: "write",
    readOnly: false,
    destructive: false,
    idempotent: false,
    source: "Moon 项目编排",
  },
  project_run_status: {
    effect: "read",
    readOnly: true,
    destructive: false,
    idempotent: true,
    source: "Moon 项目编排",
  },
  project_run_cancel: {
    effect: "write",
    readOnly: false,
    destructive: false,
    idempotent: true,
    source: "Moon 项目编排",
  },
  schedule_manage: {
    effect: "write",
    readOnly: false,
    destructive: false,
    idempotent: false,
    source: "Moon 项目编排",
  },
})

export function describeOrchestratorTool(name) {
  return Object.hasOwn(ORCHESTRATOR_TOOL_POLICIES, name)
    ? ORCHESTRATOR_TOOL_POLICIES[name]
    : undefined
}

function formatJsonResult(payload, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    details: payload,
    ...(isError ? { isError: true } : {}),
  }
}

async function resolveDefaultModel(models) {
  const { connections } = await models.store.read()
  const connection = connections.find((item) => item.models?.length)
  if (!connection) throw new Error("请先配置可用模型。")
  const [model] = connection.models
  // Pi 按从 off 到最高等级的顺序返回模型实际支持的等级。
  const [thinking] = getSupportedThinkingLevels(model)
  if (!thinking) throw new Error("默认模型没有可用的思考等级，请检查模型配置。")
  return { connectionId: connection.id, modelId: model.id, thinking }
}

const scheduleListFields = scheduleOperations.scheduleList.request.properties
const { limit, cursor, query } = scheduleListFields
const scheduleFields = scheduleSchemas.ScheduleDefinition.properties
const { requestId, runId } =
  scheduleOperations.scheduleCancel.request.properties
const taskId = scheduleOperations.scheduleRuns.request.properties.id
const scheduleActions = {
  list: {
    fields: { state: scheduleListFields.state, query, limit, cursor },
    required: [],
  },
  runs: { fields: { taskId, limit, cursor }, required: ["taskId"] },
  cancel: { fields: { runId, requestId }, required: ["runId"] },
  delete: {
    fields: {
      taskId,
      requestId,
      revision:
        scheduleOperations.scheduleRemove.request.properties.expectedRevision,
    },
    required: ["taskId", "revision"],
  },
  create: {
    fields: {
      projectId: { type: "string", minLength: 1, maxLength: 128 },
      requestId,
      name: scheduleFields.name,
      prompt: scheduleFields.prompt,
      timing: scheduleSchemas.ScheduleTiming,
      permissionMode: scheduleFields.permissionMode,
      state: scheduleOperations.scheduleCreate.request.properties.state,
    },
    required: ["projectId", "prompt", "timing"],
  },
}
const scheduleParameters = {
  type: "object",
  properties: {
    action: { type: "string", enum: Object.keys(scheduleActions) },
    ...Object.assign(
      {},
      ...Object.values(scheduleActions).map((item) => item.fields)
    ),
    state: scheduleListFields.state,
    limit: { ...limit, maximum: 100 },
  },
  required: ["action"],
  additionalProperties: false,
}

const MAX_ARTIFACTS = 32
function normalizeInputArtifacts(items = []) {
  if (!Array.isArray(items) || items.length > MAX_ARTIFACTS)
    throw new Error("每次委托最多接收 32 个 ResourceRef。")
  return items.map((item) => {
    if (!isResourceRef(item) || JSON.stringify(item).length > 8192)
      throw new Error("需要有效的 ResourceRef v1，每项最多 8192 个字符。")
    return createResourceRef(item)
  })
}

function refKey(ref) {
  return JSON.stringify([ref.provider, ref.kind, ref.id, ref.revision])
}

function isActiveRun(record) {
  return (
    record.live ||
    ["queued", "running", "awaiting_approval", "unknown"].includes(
      record.status
    )
  )
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

async function localFile(root, id) {
  assertLocalPath(id)
  const path = resolve(root, id)
  if (!withinProject(root, path)) throw new Error("文件不在授权项目内。")
  const canonical = await realpath(path)
  if (!withinProject(root, canonical) || !(await stat(canonical)).isFile())
    throw new Error("交付文件越界或不可用。")
  return canonical
}

function pushArtifact(artifacts, seen, ref) {
  if (!ref || typeof ref !== "object") return
  const key = refKey(ref)
  if (seen.has(key)) return
  seen.add(key)
  artifacts.push(ref)
}

function extractArtifactsFromEntries(entries, runId, requestId) {
  const end = entries.findLastIndex(
    (item) =>
      item.type === "custom" &&
      item.customType === "moon-run-result" &&
      item.data?.runId === runId
  )
  if (end < 0) throw new Error("未找到本轮终态回执。")
  const start = entries
    .slice(0, end)
    .findLastIndex(
      (item) =>
        item.type === "custom" &&
        item.customType === "moon-request" &&
        item.data?.runId === runId &&
        item.data?.clientRequestId === requestId
    )
  if (start < 0) throw new Error("未找到本轮输入。")
  const turnEntries = entries.slice(start + 1, end)
  if (
    !turnEntries.some(
      (item) => item.type === "message" && item.message?.role === "user"
    ) ||
    turnEntries.some(
      (item) =>
        item.type === "custom" &&
        ["moon-request", "moon-run-result"].includes(item.customType)
    )
  )
    throw new Error("会话轮次边界不明确。")

  const summary =
    turnEntries
      .findLast(
        (item) => item.type === "message" && item.message?.role === "assistant"
      )
      ?.message?.content?.filter((c) => c.type === "text")
      ?.map((c) => c.text)
      ?.join("\n") ?? ""

  const seen = new Set()
  const artifacts = []
  for (const item of turnEntries) {
    if (item.type !== "message" || item.message?.role !== "toolResult") continue
    if (item.message.isError) continue
    const details = item.message?.details
    // 1. 直接保留工具结果中已有的标准 ResourceRef[]
    if (Array.isArray(details?.artifacts)) {
      for (const candidate of details.artifacts) {
        if (isResourceRef(candidate)) pushArtifact(artifacts, seen, candidate)
      }
    }
    if (isResourceRef(details?.resourceRef)) {
      pushArtifact(artifacts, seen, details.resourceRef)
    }

    // 2. 从 moonDelivery.payload 提取文件/URL/嵌套 ResourceRef
    const delivery = details?.moonDelivery
    if (!delivery || typeof delivery !== "object") continue
    let payload = {}
    if (typeof delivery.payload === "string") {
      try {
        payload = JSON.parse(delivery.payload)
      } catch {
        payload = {}
      }
    } else if (delivery.payload && typeof delivery.payload === "object") {
      payload = delivery.payload
    }
    if (!payload || typeof payload !== "object") continue
    if (isResourceRef(payload)) {
      pushArtifact(artifacts, seen, payload)
    }
    if (Array.isArray(payload.artifacts)) {
      for (const candidate of payload.artifacts) {
        if (isResourceRef(candidate)) pushArtifact(artifacts, seen, candidate)
      }
    }
    if (
      typeof payload.path === "string" &&
      payload.path.trim() &&
      payload.path.length <= 2048
    ) {
      pushArtifact(
        artifacts,
        seen,
        createResourceRef({
          provider: "moon-project-run",
          kind: "file",
          id: payload.path,
          snapshot: {
            title:
              String(payload.name || basename(payload.path) || payload.path)
                .trim()
                .slice(0, 512) || "文件",
          },
        })
      )
    }
    if (
      typeof payload.url === "string" &&
      payload.url.trim() &&
      payload.url.length <= 2048
    ) {
      pushArtifact(
        artifacts,
        seen,
        createResourceRef({
          provider: "moon-project-run",
          kind: "url",
          id: payload.url,
          snapshot: {
            title:
              String(payload.title || payload.url)
                .trim()
                .slice(0, 512) || "链接",
          },
        })
      )
    }
  }

  return { summary, artifacts }
}

function serializeRecord(record) {
  return {
    runId: record.runId,
    requestId: record.requestId,
    requestFingerprint: record.requestFingerprint || undefined,
    sessionId: record.sessionId,
    parentSessionId: record.parentSessionId || undefined,
    projectId: record.projectId,
    projectName: record.projectName,
    projectPath: record.projectPath,
    cancelRequested: record.cancelRequested,
    stopError: record.stopError,
    workspaceId: record.workspaceId,
    permissionMode: record.permissionMode,
    status: record.status,
    conversationRunId: record.conversationRunId || undefined,
    inputArtifacts: record.inputArtifacts?.length
      ? record.inputArtifacts
      : undefined,
    summary: record.summary,
    artifacts: record.artifacts,
    artifactWarning: record.artifactWarning,
    persistWarning: record.persistWarning,
    error: record.error,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export function createProjectOrchestrator({
  directory,
  projects,
  workspaces,
  conversations,
  conversationStore,
  models,
  materials,
  schedules,
  mcp,
  ensureConversationsReady,
  maxConcurrentRuns = DEFAULT_MAX_CONCURRENT_RUNS,
}) {
  const storeDir = directory ? join(directory, "project-orchestrator") : null
  const storeFile = storeDir ? join(storeDir, "runs.json") : null

  const runs = new Map()
  const byRequestId = new Map()
  const pending = new Map()
  const orchestratedSessions = new Set()
  const sessionProjectMap = new Map()
  const parents = new Map()
  const queue = []
  const workers = new Set()
  let loaded = false
  let closed = false
  let persistChain = Promise.resolve()

  function publish(record) {
    runs.set(record.runId, record)
    byRequestId.set(record.requestId, record)
    orchestratedSessions.add(record.sessionId)
    sessionProjectMap.set(record.sessionId, record.projectId)
    if (record.parentSessionId)
      parents.set(record.sessionId, record.parentSessionId)
  }

  function hydrateFromDiskSync() {
    if (loaded) return
    if (!storeFile) throw new Error("未配置项目执行索引目录。")
    let raw
    try {
      raw = JSON.parse(readFileSync(storeFile, "utf8"))
    } catch (error) {
      if (error.code === "ENOENT") {
        loaded = true
        return
      }
      throw new Error("无法读取项目执行索引，原文件已保留。", { cause: error })
    }
    const invalid = () => {
      throw new Error("项目执行索引格式损坏，拒绝覆盖。")
    }
    if (
      raw?.version !== 1 ||
      !Array.isArray(raw.runs) ||
      !Array.isArray(raw.orchestratedSessions) ||
      !raw.sessionProjects ||
      typeof raw.sessionProjects !== "object" ||
      Array.isArray(raw.sessionProjects)
    )
      invalid()
    const ids = new Set(),
      requests = new Set()
    const owners = new Map(Object.entries(raw.parents ?? {}))
    const projectsBySession = new Map(Object.entries(raw.sessionProjects))
    for (const sid of raw.orchestratedSessions) identity(sid)
    for (const [sid, pid] of projectsBySession) {
      identity(sid)
      if (typeof pid !== "string" || !pid) invalid()
    }
    for (const [sid, parent] of owners) {
      identity(parent)
      if (!projectsBySession.has(sid)) invalid()
    }
    for (const item of raw.runs) {
      identity(item?.runId)
      identity(item.requestId)
      identity(item.sessionId)
      if (item.parentSessionId) identity(item.parentSessionId)
      if (
        ids.has(item.runId) ||
        requests.has(item.requestId) ||
        !item.projectId ||
        !item.workspaceId ||
        ![
          "queued",
          "running",
          "awaiting_approval",
          "completed",
          "failed",
          "cancelled",
          "interrupted",
          "unknown",
        ].includes(item.status) ||
        (projectsBySession.has(item.sessionId) &&
          projectsBySession.get(item.sessionId) !== item.projectId) ||
        (owners.has(item.sessionId) &&
          owners.get(item.sessionId) !== item.parentSessionId)
      )
        invalid()
      if (item.inputArtifacts) normalizeInputArtifacts(item.inputArtifacts)
      if (
        item.artifacts &&
        (!Array.isArray(item.artifacts) || !item.artifacts.every(isResourceRef))
      )
        invalid()
      ids.add(item.runId)
      requests.add(item.requestId)
      projectsBySession.set(item.sessionId, item.projectId)
      if (item.parentSessionId) owners.set(item.sessionId, item.parentSessionId)
    }
    for (const sid of raw.orchestratedSessions) orchestratedSessions.add(sid)
    for (const [sid, pid] of projectsBySession) {
      orchestratedSessions.add(sid)
      sessionProjectMap.set(sid, pid)
    }
    for (const [sid, parent] of owners) parents.set(sid, parent)
    for (const item of raw.runs)
      publish({ ...serializeRecord(item), live: false })
    loaded = true
  }

  function allowed(scope) {
    if (closed || !scope?.sessionId) return false
    try {
      hydrateFromDiskSync()
      return canOrchestrate(scope, orchestratedSessions)
    } catch (error) {
      console.error("[project-orchestrator]", error.message)
      return false
    }
  }

  // The candidate stays private until the atomic rename. Later writes see
  // either all indexes updated or none, even after a failed submission.
  function persist(candidate) {
    const op = persistChain.then(async () => {
      const records = [...runs.values()]
      if (candidate) {
        if (closed) throw new Error("项目执行服务正在关闭。")
        candidate.signal?.throwIfAborted()
        if (
          records.some(
            (r) => r.sessionId === candidate.sessionId && isActiveRun(r)
          )
        )
          throw new Error("该子会话已有执行中或待核对的任务。")
        records.push(candidate)
      }
      const inactive = records.filter((r) => !isActiveRun(r))
      const discard = inactive.slice(
        0,
        Math.max(0, records.length - MAX_PERSISTED_RUNS)
      )
      const dropped = new Set(discard)
      const ownership = new Map(sessionProjectMap),
        parentIds = new Map(parents)
      const children = new Set(orchestratedSessions)
      if (candidate) {
        children.add(candidate.sessionId)
        ownership.set(candidate.sessionId, candidate.projectId)
        parentIds.set(candidate.sessionId, candidate.parentSessionId)
      }
      const payload = {
        version: 1,
        orchestratedSessions: [...children],
        sessionProjects: Object.fromEntries(ownership),
        parents: Object.fromEntries(parentIds),
        runs: records.filter((r) => !dropped.has(r)).map(serializeRecord),
      }
      await mkdir(storeDir, { recursive: true })
      await replaceJson(storeFile, payload, { signal: candidate?.signal })
      for (const r of discard) {
        runs.delete(r.runId)
        byRequestId.delete(r.requestId)
      }
      if (candidate) publish(candidate)
    })
    persistChain = op.catch(() => {})
    return op
  }

  async function checkpoint(record) {
    record.updatedAt = new Date().toISOString()
    try {
      await persist()
    } catch {
      record.persistWarning = "项目执行状态保存失败，请核对会话回执。"
    }
  }

  function pumpQueue() {
    while (!closed && workers.size < maxConcurrentRuns && queue.length) {
      const record = queue.shift()
      const worker = withRequestContext(record.context, () =>
        executeQueuedRun(record)
      )
      workers.add(worker)
      void worker.finally(() => {
        workers.delete(worker)
        pumpQueue()
      })
    }
  }

  async function projectsList(signal, scope) {
    hydrateFromDiskSync()
    requireOrchestrator(scope, orchestratedSessions)
    const items = await projects.list(signal)
    const enriched = await Promise.all(
      items.map(async (item) => {
        if (item.available === false)
          return { projectId: item.id, name: item.name, available: false }
        const meta = await readMoonProjectMeta(item.path)
        return {
          projectId: item.id,
          name: item.metadata?.label || item.name,
          path: item.path,
          available: item.available !== false,
          role: meta.role,
          purpose: meta.purpose || item.metadata?.label || "",
          tags: item.metadata?.tags ?? [],
          maxPermissionMode: meta.maxPermissionMode,
          inheritGlobal: meta.inheritGlobal,
        }
      })
    )
    return { projects: enriched }
  }

  async function resolveProject(projectId, signal) {
    const items = await projects.list(signal)
    const target = items.find(
      (item) =>
        item.id === projectId ||
        (Array.isArray(item.aliases) && item.aliases.includes(projectId))
    )
    if (!target) {
      throw new Error(`未找到已登记的项目：${projectId}`)
    }
    if (target.available === false) {
      throw new Error(`项目目录不可访问：${target.path}`)
    }
    return target
  }

  async function ensureWorkspaceForProject(project, signal) {
    const workspace = project.workspaceId
      ? await workspaces.get(project.workspaceId, signal)
      : await workspaces.add(project.path, signal, false)
    await assertProjectWorkspace(project.path, workspace)
    return workspace
  }

  async function authorizedTarget(projectId, signal, scope, requested, source) {
    const target = await resolveProject(projectId, signal)
    const meta = await authorizeProjectExecution(mcp, target.path)
    const parentMode =
      typeof scope.permissionMode === "function"
        ? scope.permissionMode()
        : scope.permissionMode
    const permissionMode = intersectPermissionMode({
      requested,
      parentMode,
      source,
      projectMaxMode: meta.maxPermissionMode,
    })
    return { project: { ...target, path: meta.canonical }, permissionMode }
  }

  function snapshotRun(record) {
    const pendingApprovals =
      record.live && record.status === "running" && record.conversationRunId
        ? conversations.permissions.pendingFor(record.sessionId)
        : []
    const status =
      record.status === "running" && pendingApprovals.length > 0
        ? "awaiting_approval"
        : record.status
    return {
      runId: record.runId,
      requestId: record.requestId,
      conversationRunId: record.conversationRunId,
      cancelRequested: record.cancelRequested,
      stopError: record.stopError,
      sessionId: record.sessionId,
      projectId: record.projectId,
      projectName: record.projectName,
      workspaceId: record.workspaceId,
      permissionMode: record.permissionMode,
      status,
      ...(pendingApprovals.length > 0
        ? {
            pendingApprovalCount: pendingApprovals.length,
            message: "子任务正在等待人工审批，请在对应项目会话中接管确认。",
          }
        : {}),
      ...(record.inputArtifacts?.length
        ? { inputArtifacts: record.inputArtifacts }
        : {}),
      ...(record.summary !== undefined ? { summary: record.summary } : {}),
      ...(record.artifacts ? { artifacts: record.artifacts } : {}),
      ...(record.artifactWarning
        ? { artifactWarning: record.artifactWarning }
        : {}),
      ...(record.persistWarning
        ? { persistWarning: record.persistWarning }
        : {}),
      ...(record.error ? { error: record.error } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  async function prepareInputs(record) {
    const attachments = []
    const refs = record.inputArtifacts
    for (const ref of refs) {
      if (ref.kind !== "file") continue
      assertLocalPath(ref.id)
      const cwd = record.projectPath
      let path,
        scope = "workspace"
      if (isAbsolute(ref.id) && !withinProject(cwd, ref.id)) {
        const source = [...runs.values()].find(
          (r) =>
            r.parentSessionId === record.parentSessionId &&
            r.status === "completed" &&
            r.projectPath &&
            r.artifacts?.some((item) => refKey(item) === refKey(ref))
        )
        if (!source) throw new Error("跨项目文件缺少本会话的已完成交付记录。")
        const origin = await resolveProject(
          source.projectId,
          record.abort.signal
        )
        if (origin.path !== source.projectPath)
          throw new Error("来源项目目录已变化。")
        path = await localFile(origin.path, ref.id)
        if (path !== ref.id) throw new Error("交付文件路径已变化。")
        scope = "selected"
      } else path = await localFile(cwd, ref.id)
      const [material] = await materials.prepare(
        record.sessionId,
        cwd,
        [path],
        scope,
        record.abort.signal
      )
      if (
        material?.status !== "ready" ||
        !["image", "file"].includes(material.type)
      )
        throw new Error(material?.error || "无法准备交付文件。")
      attachments.push(material)
    }
    return {
      materials: attachments,
      prompt: refs.length
        ? "[上游交付物 ResourceRef v1]\\n" +
          JSON.stringify(refs) +
          "\\n\\n" +
          record.prompt
        : record.prompt,
    }
  }

  async function extractArtifactsForRecord(record) {
    try {
      const conv = await conversationStore.get(record.sessionId)
      if (!conv || !record.conversationRunId) throw new Error("缺少会话回执。")
      const manager = await conversations.fileManager(conv)
      const result = extractArtifactsFromEntries(
        manager.getEntries(),
        record.conversationRunId,
        record.requestId
      )
      record.summary = result.summary
      const seen = new Set()
      for (const ref of result.artifacts) {
        try {
          if (record.artifacts.length >= MAX_ARTIFACTS)
            throw new Error("交付物数量超限。")
          const id =
            ref.kind === "file"
              ? await localFile(record.projectPath, ref.id)
              : ref.id
          const item = createResourceRef({ ...ref, id })
          if (JSON.stringify(item).length > 8192)
            throw new Error("交付物过大。")
          pushArtifact(record.artifacts, seen, item)
        } catch {
          record.artifactWarning = "部分交付物越界、不可用或超限，已跳过。"
        }
      }
    } catch (error) {
      record.artifactWarning = "交付物提取失败：" + error.message
    }
  }

  async function applyOutcome(record, outcome) {
    record.conversationRunId =
      outcome.conversationRunId || record.conversationRunId
    record.error = outcome.issue?.summary
    if (outcome.status === "completed") {
      record.artifacts = []
      await extractArtifactsForRecord(record)
      record.status = "completed"
    } else if (outcome.status === "interrupted" && record.cancelRequested) {
      record.status = "cancelled"
    } else if (["failed", "interrupted"].includes(outcome.status)) {
      record.status = outcome.status
    } else {
      record.status = "unknown"
      record.error ||= "执行结果待核对，未自动重发。"
    }
  }

  async function recoverPersistedRun(record) {
    if (record.recovery) return record.recovery
    if (record.live || !isActiveRun(record)) return
    record.recovery = (async () => {
      try {
        await ensureConversationsReady()
        const outcome = await conversations.scheduledOutcome({
          sessionId: record.sessionId,
          clientRequestId: record.requestId,
          conversationRunId: record.conversationRunId,
        })
        await applyOutcome(record, outcome)
      } catch (error) {
        record.status = "unknown"
        record.error = "恢复执行回执失败：" + error.message
      }
      await checkpoint(record)
    })()
    try {
      await record.recovery
    } finally {
      delete record.recovery
    }
  }

  async function stopChild(record) {
    if (!record.conversationRunId || record.stopPending)
      return record.stopPending
    record.stopPending = (async () => {
      try {
        await conversations.stop(record.sessionId, record.conversationRunId)
        record.stopError = undefined
      } catch (error) {
        record.stopError = "停止未确认：" + error.message
      }
    })()
    try {
      await record.stopPending
    } finally {
      delete record.stopPending
    }
  }

  async function reuseMode(
    sessionId,
    project,
    workspaceId,
    scope,
    cap,
    signal
  ) {
    if (
      parents.get(sessionId) !== scope.sessionId ||
      sessionProjectMap.get(sessionId) !== project.id ||
      sessionId === scope.sessionId
    )
      throw new Error("仅允许复用本主会话在该项目的委托子会话。")
    const existing = await conversationStore.get(sessionId, signal)
    if (
      !existing ||
      existing.workspaceId !== workspaceId ||
      existing.cwd !== project.path
    )
      throw new Error("子会话与目标工作区不匹配。")
    const previous = await conversations.permissions.read(sessionId, signal)
    return intersectPermissionMode({
      requested: cap,
      parentMode: previous?.mode,
      source: "local",
    })
  }

  async function executeQueuedRun(record) {
    const { scope, abort } = record
    record.status = "running"
    let started = false
    try {
      await checkpoint(record)
      abort.signal.throwIfAborted()
      await ensureConversationsReady()
      const ctx = requireOrchestrator(scope, orchestratedSessions)
      const { project, permissionMode } = await authorizedTarget(
        record.projectId,
        abort.signal,
        scope,
        record.permissionMode,
        ctx.source
      )
      if (
        project.id !== record.projectId ||
        project.path !== record.projectPath ||
        (project.workspaceId && project.workspaceId !== record.workspaceId)
      )
        throw new Error("目标项目绑定已变化。")
      await assertProjectWorkspace(
        project.path,
        await workspaces.get(record.workspaceId, abort.signal)
      )
      record.permissionMode = record.reused
        ? await reuseMode(
            record.sessionId,
            project,
            record.workspaceId,
            scope,
            permissionMode,
            abort.signal
          )
        : permissionMode
      const inputs = await prepareInputs(record)
      const parent = await conversations.permissions.read(
        record.parentSessionId,
        abort.signal
      )
      const current = await authorizeProjectExecution(mcp, project.path)
      if (current.canonical !== record.projectPath)
        throw new Error("执行目录已变化。")
      record.permissionMode = intersectPermissionMode({
        requested: record.permissionMode,
        parentMode: parent.mode,
        projectMaxMode: current.maxPermissionMode,
        source: requireOrchestrator(scope, orchestratedSessions).source,
      })
      abort.signal.throwIfAborted()
      started = true
      const outcome = await conversations.runScheduled(
        {
          projectRun: true,
          sessionId: record.sessionId,
          clientRequestId: record.requestId,
          definition: {
            ...inputs,
            name: "主 Bot 委托 · " + record.projectName,
            workspaceId: record.workspaceId,
            ...record.model,
            permissionMode: record.permissionMode,
          },
        },
        abort.signal,
        (progress) => {
          record.conversationRunId = progress.conversationRunId
          record.permissionMode = progress.permissionMode
          if (record.cancelRequested) void stopChild(record)
          void checkpoint(record)
        }
      )
      await record.stopPending
      await applyOutcome(record, outcome)
    } catch (error) {
      record.status = started
        ? "unknown"
        : record.cancelRequested
          ? "cancelled"
          : "failed"
      if (record.status !== "cancelled") record.error = error.message
    } finally {
      await finish(record)
    }
  }

  async function finish(record) {
    await checkpoint(record)
    record.live = false
    record.resolveDone()
    for (const key of [
      "scope",
      "context",
      "abort",
      "resolveDone",
      "prompt",
      "model",
    ])
      delete record[key]
  }

  async function waitForRun(record, input, signal) {
    await recoverPersistedRun(record)
    if (input.mode === "sync" && record.live) {
      const ms =
        Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
          ? Math.min(input.timeoutMs, 300000)
          : 120000
      const deadline = Date.now() + ms
      while (record.live && !signal?.aborted && Date.now() < deadline) {
        if (snapshotRun(record).status === "awaiting_approval") break
        await Promise.race([
          record.done,
          new Promise((resolve) =>
            setTimeout(resolve, Math.min(SYNC_POLL_MS, deadline - Date.now()))
          ),
        ])
      }
    }
    return snapshotRun(record)
  }

  async function submitProjectRun(input, signal, scope = {}) {
    hydrateFromDiskSync()
    const context = requireOrchestrator(scope, orchestratedSessions)
    if (closed) throw new Error("项目执行服务已关闭。")
    const projectId = input.projectId?.trim()
    const prompt = input.prompt?.trim()
    if (!projectId || !prompt) throw new Error("需要项目 ID 和任务指令。")
    const requestId = input.requestId ?? randomUUID()
    identity(requestId)
    if (input.sessionId !== undefined) identity(input.sessionId)
    if (
      !["workspace", "read-only"].includes(input.permissionMode ?? "workspace")
    )
      throw new Error("委托权限只能为 workspace 或 read-only。")
    const inputArtifacts = normalizeInputArtifacts(input.artifacts)
    const { project, permissionMode: cap } = await authorizedTarget(
      projectId,
      signal,
      scope,
      input.permissionMode,
      context.source
    )
    const { thinking, ...model } = await resolveDefaultModel(models)
    const parentSessionId = scope.sessionId
    const requestFingerprint = fingerprint({
      projectId: project.id,
      projectPath: project.path,
      prompt,
      sessionId: input.sessionId,
      inputArtifacts,
      permissionMode: input.permissionMode ?? "workspace",
      model,
      thinking,
      parentSessionId,
      source: context.source,
    })
    const inflight = pending.get(requestId)
    const existing = byRequestId.get(requestId)
    if (inflight || existing) {
      if ((inflight || existing).requestFingerprint !== requestFingerprint)
        throw new Error(
          "请求标识已用于不同任务或缺少原始指纹，请使用新的 requestId。"
        )
      return waitForRun(
        inflight ? await inflight.accepted : existing,
        input,
        signal
      )
    }

    const accepted = (async () => {
      await ensureConversationsReady()
      if (input.sessionId && parents.get(input.sessionId) === parentSessionId) {
        for (const previous of runs.values())
          if (previous.sessionId === input.sessionId && isActiveRun(previous))
            await recoverPersistedRun(previous)
      }
      const workspace = await ensureWorkspaceForProject(project, signal)
      const sessionId = input.sessionId ?? randomUUID()
      const permissionMode = input.sessionId
        ? await reuseMode(sessionId, project, workspace.id, scope, cap, signal)
        : cap
      const now = new Date().toISOString()
      const { promise: done, resolve: resolveDone } = Promise.withResolvers()
      const record = {
        runId: randomUUID(),
        requestId,
        requestFingerprint,
        sessionId,
        parentSessionId,
        projectId: project.id,
        projectName: project.metadata?.label || project.name,
        projectPath: project.path,
        workspaceId: workspace.id,
        permissionMode,
        inputArtifacts,
        prompt,
        model: { ...model, thinking },
        scope,
        context,
        reused: !!input.sessionId,
        signal,
        status: "queued",
        live: true,
        abort: new AbortController(),
        createdAt: now,
        updatedAt: now,
        done,
        resolveDone,
      }
      await persist(record)
      delete record.signal
      if (closed) {
        record.status = "interrupted"
        await finish(record)
      } else {
        queue.push(record)
        pumpQueue()
      }
      return record
    })()
    pending.set(requestId, { requestFingerprint, accepted })
    let record
    try {
      record = await accepted
    } finally {
      pending.delete(requestId)
    }
    return waitForRun(record, input, signal)
  }

  async function ownedRun(runId, scope) {
    hydrateFromDiskSync()
    requireOrchestrator(scope, orchestratedSessions)
    const record = runs.get(runId)
    if (!record || record.parentSessionId !== scope.sessionId)
      throw new Error("未找到本会话的项目执行记录。")
    await recoverPersistedRun(record)
    return record
  }

  async function getProjectRunStatus(runId, scope) {
    return snapshotRun(await ownedRun(runId, scope))
  }

  async function cancelProjectRun(runId, scope) {
    const record = await ownedRun(runId, scope)
    if (!record.live) return snapshotRun(record)
    if (record.status === "queued") {
      const index = queue.indexOf(record)
      if (index < 0) return snapshotRun(record)
      queue.splice(index, 1)
      record.status = "cancelled"
      await finish(record)
    } else if (record.status === "running") {
      record.cancelRequested = true
      record.abort.abort()
      await stopChild(record)
      await checkpoint(record)
    }
    return snapshotRun(record)
  }

  function beginClose() {
    closed = true
    for (const record of queue.splice(0)) {
      record.status = "interrupted"
      void finish(record)
    }
    for (const record of runs.values()) if (record.live) record.abort?.abort()
  }

  async function close({ strict = false } = {}) {
    beginClose()
    await Promise.allSettled([...pending.values()].map((item) => item.accepted))
    await Promise.allSettled([
      ...workers,
      ...[...runs.values()].map((r) => r.recovery),
    ])
    await persistChain
    if (strict && [...runs.values()].some((r) => r.persistWarning))
      throw new Error("项目执行状态保存未确认。")
  }

  // ScheduleService has already claimed this occurrence. Keep its identity
  // and receipt instead of submitting a second, independently queued run.
  async function validateScheduledAgent(definition, signal, seals) {
    const workspace = await workspaces.get(definition.workspaceId, signal)
    if (!workspace?.available)
      throw operationError(
        "schedule_workspace",
        "工作区已移除或不可访问，请重新选择。",
        "reload"
      )
    const { connections } = await models.store.read()
    if (
      !connections
        .find((c) => c.id === definition.connectionId)
        ?.models.some((m) => m.id === definition.modelId)
    )
      throw operationError(
        "schedule_model",
        "所选模型已移除，请重新选择模型。",
        "settings"
      )
    const ctx = requestContext()
    if (ctx.source !== "local" || ctx.legacyQueue)
      throw operationError(
        "schedule_authorization",
        "仅本机可授权定时任务。",
        "none"
      )
    try {
      const { canonical, maxPermissionMode } = await authorizeProjectExecution(
        mcp,
        workspace.path
      )
      await assertProjectWorkspace(canonical, workspace)
      const registered = await projects.list(signal)
      const target = registered.find(
        (p) =>
          p.available &&
          p.path === canonical &&
          (p.workspaceId === workspace.id || p.aliases?.includes(workspace.id))
      )
      if (
        !target ||
        (seals &&
          (seals.projectId !== target.id ||
            seals.canonicalPath !== canonical ||
            !seals.orchestratorParentSessionId))
      )
        throw new Error("项目绑定已变化。")
      const parentMode = seals
        ? (
            await conversations.permissions.read(
              seals.orchestratorParentSessionId,
              signal
            )
          ).mode
        : definition.permissionMode
      return intersectPermissionMode({
        requested: definition.permissionMode,
        parentMode,
        projectMaxMode: maxPermissionMode,
        source: ctx.source,
      })
    } catch {
      signal?.throwIfAborted()
      throw operationError(
        "schedule_authorization",
        "项目执行授权未通过，请核对项目绑定、权限上限及本机 MCP 批准状态。",
        "check"
      )
    }
  }

  async function executeScheduledAgent(run, signal, onProgress) {
    let permissionMode
    try {
      await ensureConversationsReady()
      permissionMode = await validateScheduledAgent(
        run.definition,
        signal,
        run.seals
      )
      signal.throwIfAborted()
    } catch (error) {
      if (signal.aborted) return { status: "interrupted" }
      return {
        status: "failed",
        issue:
          error.issue ??
          operationError(
            "schedule_preflight",
            "无法完成定时任务执行前检查，请重新核对。",
            "check"
          ).issue,
      }
    }
    return conversations.runScheduled(
      {
        projectRun: true,
        sessionId: run.sessionId,
        clientRequestId: run.clientRequestId,
        definition: { ...run.definition, permissionMode },
      },
      signal,
      onProgress
    )
  }

  async function scheduleManage(input, signal, callerScope = {}) {
    hydrateFromDiskSync()
    const ctx = requireOrchestrator(callerScope, orchestratedSessions)
    const owner = callerScope.sessionId
    assertSchema(scheduleParameters, input)
    const { action, limit, cursor } = input
    const { fields, required } = scheduleActions[action]
    assertSchema(
      {
        type: "object",
        properties: { action: scheduleParameters.properties.action, ...fields },
        required,
        additionalProperties: false,
      },
      input
    )
    if (limit > 100) throw new Error("每页最多 100 项。")
    if (action === "list")
      return schedules.list(
        input.state,
        input.query,
        limit,
        cursor,
        undefined,
        signal,
        owner
      )
    if (action === "runs")
      return schedules.runs(input.taskId, limit, cursor, signal, owner)
    const requestId = input.requestId ?? randomUUID()
    if (action === "cancel")
      return schedules.cancel(input.runId, requestId, signal, owner)
    if (action === "delete")
      return schedules.remove(
        input.taskId,
        input.revision,
        requestId,
        signal,
        owner
      )
    const { project, permissionMode } = await authorizedTarget(
      input.projectId,
      signal,
      callerScope,
      input.permissionMode,
      ctx.source
    )
    const workspace = await ensureWorkspaceForProject(project, signal)
    const definition = {
      name: input.name ?? (project.name + " 定时任务").slice(0, 120),
      prompt: input.prompt,
      workspaceId: workspace.id,
      ...(await resolveDefaultModel(models)),
      permissionMode,
      timing: input.timing,
    }
    const state = input.state ?? "active"
    assertSchema(scheduleOperations.scheduleCreate.request, {
      requestId,
      definition,
      state,
    })
    return schedules.create(requestId, definition, state, signal, {
      orchestratorParentSessionId: owner,
      projectId: project.id,
      canonicalPath: project.path,
    })
  }

  function piExtension(cwd, scope = {}) {
    return {
      name: ORCHESTRATOR_EXTENSION_NAME,
      factory: (pi) => {
        if (!allowed(scope)) return

        pi.registerTool({
          name: "projects_list",
          label: "列出已登记项目",
          description:
            "列出所有已登记的 *work 项目目录、用途摘要（purpose）与可用状态，供跨项目编排路由。",
          parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          async execute(_toolCallId, _params, signal) {
            try {
              return formatJsonResult(await projectsList(signal, scope))
            } catch (error) {
              return formatJsonResult(
                { ok: false, error: error.message || String(error) },
                true
              )
            }
          },
        })

        pi.registerTool({
          name: "project_run",
          label: "委托项目执行任务",
          description:
            "向指定 projectId 的项目目录提交子任务（异步返回 runId；mode='sync' 可等待完成或人工审批挂起），支持传入上游 artifacts（ResourceRef[]），交付结果包含 summary 与 ResourceRef[] artifacts。",
          parameters: {
            type: "object",
            properties: {
              projectId: { type: "string", minLength: 1 },
              prompt: { type: "string", minLength: 1 },
              sessionId: { type: "string" },
              requestId: { type: "string" },
              mode: { type: "string", enum: ["async", "sync"] },
              permissionMode: {
                type: "string",
                enum: ["read-only", "workspace"],
              },
              artifacts: {
                type: "array",
                maxItems: MAX_ARTIFACTS,
                items: {
                  type: "object",
                  properties: {
                    version: { type: "integer", const: 1 },
                    revision: { type: "string" },
                    provider: { type: "string" },
                    kind: { type: "string" },
                    id: { type: "string" },
                    snapshot: { type: "object" },
                  },
                  required: ["version", "provider", "kind", "id"],
                },
              },
              timeoutMs: { type: "integer", minimum: 1000, maximum: 300000 },
            },
            required: ["projectId", "prompt"],
            additionalProperties: false,
          },
          async execute(_toolCallId, params, signal) {
            try {
              return formatJsonResult(
                await submitProjectRun(params, signal, scope)
              )
            } catch (error) {
              return formatJsonResult(
                { ok: false, error: error.message || String(error) },
                true
              )
            }
          },
        })

        pi.registerTool({
          name: "project_run_status",
          label: "查询项目任务状态",
          description:
            "按 runId 查询已提交项目子任务的执行状态（支持重启恢复）、等待审批提醒、交付 summary 与 ResourceRef[] artifacts。",
          parameters: {
            type: "object",
            properties: {
              runId: { type: "string", minLength: 1 },
            },
            required: ["runId"],
            additionalProperties: false,
          },
          async execute(_toolCallId, params) {
            try {
              return formatJsonResult(
                await getProjectRunStatus(params.runId, scope)
              )
            } catch (error) {
              return formatJsonResult(
                { ok: false, error: error.message || String(error) },
                true
              )
            }
          },
        })

        pi.registerTool({
          name: "project_run_cancel",
          label: "取消项目任务",
          description: "按 runId 取消正在排队或运行中的项目子任务。",
          parameters: {
            type: "object",
            properties: {
              runId: { type: "string", minLength: 1 },
            },
            required: ["runId"],
            additionalProperties: false,
          },
          async execute(_toolCallId, params) {
            try {
              return formatJsonResult(
                await cancelProjectRun(params.runId, scope)
              )
            } catch (error) {
              return formatJsonResult(
                { ok: false, error: error.message || String(error) },
                true
              )
            }
          },
        })

        pi.registerTool({
          name: "schedule_manage",
          label: "管理项目定时任务",
          description:
            "管理本主会话创建的项目定时任务。list 列表，runs 需 taskId，cancel 需 runId，delete 需 taskId 和 revision，create 需 projectId、prompt、timing，可选 active 或 paused。写操作可传 requestId 重试。",
          parameters: scheduleParameters,
          async execute(_toolCallId, params, signal) {
            try {
              return formatJsonResult(
                await scheduleManage(params, signal, scope)
              )
            } catch (error) {
              return formatJsonResult(
                { ok: false, error: error.message || String(error) },
                true
              )
            }
          },
        })
      },
    }
  }

  return {
    allowed,
    beginClose,
    close,
    projectsList,
    submitProjectRun,
    getProjectRunStatus,
    cancelProjectRun,
    scheduleManage,
    validateScheduledAgent,
    executeScheduledAgent,
    piExtension,
    isOrchestratedSession: (sessionId) => {
      hydrateFromDiskSync()
      return orchestratedSessions.has(sessionId)
    },
  }
}

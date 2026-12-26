import { settleResources } from "./close-resources.mjs"
import { ConversationTranscript } from "./conversation-transcript.mjs"
import { ConversationRun } from "./conversation-run.mjs"
import { PiHistory } from "./pi-history.mjs"
import { ConversationEvents } from "./conversation-events.mjs"
import {
  requireValue,
  providerId,
  identity,
  restoredIssue,
  storageIssue,
  queueFailure,
  continuation,
  acceptedInput,
} from "./conversation-core.mjs"
export { acceptedRequestIds } from "./conversation-core.mjs"

import { join } from "node:path"
import { readFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"

import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models"
import { ConversationQueue } from "./conversation-queue.mjs"
import { ConversationControls } from "./conversation-controls.mjs"
import { ConversationLive } from "./conversation-live.mjs"
import { ConversationPermissions } from "./conversation-permissions.mjs"
import { ConversationCommands } from "./conversation-commands.mjs"
import { conversationStatistics } from "./conversation-statistics.mjs"
import { publicFailure, operationError } from "./operation-issue.mjs"
import { requestContext } from "./request-context.mjs"

import { assertSchema, schemas } from "./schema.mjs"

// Moon indexes conversations; Pi is the sole authority for transcript, context,
// compaction, provider streaming, tool execution and the on-disk JSONL format.
export class ConversationService {
  constructor(
    directory,
    models,
    sessions,
    store,
    workspaces,
    initializeStore = () => store.initialize()
  ) {
    this.directory = join(directory, "conversations", "pi")
    this.models = models
    this.sessions = sessions
    this.store = store
    this.workspaces = workspaces
    this.active = new Map()
    this.runFinishedListeners = new Set()
    this.activityListeners = new Set()
    this.persistence = new WeakMap()
    this.epoch = randomUUID()
    this.version = Date.now()
    this.closed = false
    this.maintenanceFrozen = false
    const service = this
    this.queue = new ConversationQueue(directory, {
      epoch: this.epoch,
      touch: this.touch.bind(this),
      ensureOpen: this.ensureOpen.bind(this),
      models: {
        materials: {
          beginUploadUse: this.models.materials.beginUploadUse.bind(
            this.models.materials
          ),
          resolveForPrompt: this.models.materials.resolveForPrompt.bind(
            this.models.materials
          ),
        },
        store: { read: this.models.store.read.bind(this.models.store) },
      },
      sessions: { exclusive: this.sessions.exclusive.bind(this.sessions) },
      store: {
        get: this.store.get.bind(this.store),
        update: this.store.update.bind(this.store),
      },
      restore: this.restore.bind(this),
      snapshot: this.snapshot.bind(this),
      get closed() {
        return service.closed || service.maintenanceFrozen
      },
      active: this.active,
      start: this.start.bind(this),
    })
    this.controls = new ConversationControls(
      {
        historyNotice: this.historyNotice.bind(this),
        store: {
          get: this.store.get.bind(this.store),
          list: this.store.list.bind(this.store),
          create: this.store.create.bind(this.store),
        },
        ensureOpen: this.ensureOpen.bind(this),
        restore: this.restore.bind(this),
        sessions: {
          exclusive: this.sessions.exclusive.bind(this.sessions),
          detachRuntime: this.sessions.detachRuntime.bind(this.sessions),
          readExclusive: this.sessions.readExclusive.bind(this.sessions),
          copyConfigurationExclusive:
            this.sessions.copyConfigurationExclusive.bind(this.sessions),
        },
        selection: this.selection.bind(this),
        touch: this.touch.bind(this),
        persistence: this.persistence,
        fileManager: this.fileManager.bind(this),
        active: this.active,
        directory: this.directory,
      },
      directory
    )
    this.live = new ConversationLive({
      active: this.active,
      read: this.read.bind(this),
      ensureOpen: this.ensureOpen.bind(this),
      epoch: this.epoch,
      prepareMedia: this.prepareMedia.bind(this),
      snapshot: this.snapshot.bind(this),
    })
    this.permissions = new ConversationPermissions(directory, {
      models: { plugins: this.models.plugins },
      sessions: {
        identity: this.sessions.identity.bind(this.sessions),
        exclusive: this.sessions.exclusive.bind(this.sessions),
      },
      active: this.active,
      touch: this.touch.bind(this),
      get closed() {
        return service.closed
      },
    })
    this.commands = new ConversationCommands(directory, {
      models: { plugins: this.models.plugins },
      initializeStore,
      active: this.active,
      sessions: {
        commandRunner: this.sessions.commandRunner.bind(this.sessions),
        identity: this.sessions.identity.bind(this.sessions),
        exclusive: this.sessions.exclusive.bind(this.sessions),
        refreshForRunExclusive: this.sessions.refreshForRunExclusive.bind(
          this.sessions
        ),
      },
      ensureOpen: this.ensureOpen.bind(this),
      store: this.store,
      restore: this.restore.bind(this),
      activate: this.activate.bind(this),
      selection: this.selection.bind(this),
      permissions: this.permissions,
      get closed() {
        return service.closed
      },
      touch: this.touch.bind(this),
    })

    this.conversation_transcript = new ConversationTranscript({
      persistence: this.persistence,
      historyNotice: this.historyNotice.bind(this),
      models: {
        plugins: this.models.plugins,
        mcp: { toolSource: this.models.mcp.toolSource.bind(this.models.mcp) },
      },
    })

    this.conversation_run = new ConversationRun({
      publishRunFinished: this.publishRunFinished.bind(this),
      sessions: this.sessions,
      ensureOpen: this.ensureOpen.bind(this),
      store: this.store,
      epoch: this.epoch,
      restore: this.restore.bind(this),
      queue: this.queue,
      persistence: this.persistence,
      fileManager: this.fileManager.bind(this),
      controls: this.controls,
      touch: this.touch.bind(this),
      lastStopReason: this.lastStopReason.bind(this),
      transcript: this.transcript.bind(this),
      workspaces: this.workspaces,
      selection: this.selection.bind(this),
      models: this.models,
      permissions: this.permissions,
      get closed() {
        return service.closed
      },
      snapshot: this.snapshot.bind(this),
      contextFeedback: this.contextFeedback.bind(this),
      handledNotice: this.handledNotice.bind(this),
      queuePending: this.queuePending.bind(this),
    })

    this.pi_history = new PiHistory({
      persistence: this.persistence,
      directory: this.directory,
    })

    this.conversation_events = new ConversationEvents({
      queue: this.queue,
      touch: this.touch.bind(this),
      toolExecutionCall: this.toolExecutionCall.bind(this),
    })
  }
  ensureOpen() {
    requireValue(!this.closed, "对话服务已关闭，请重新打开 Moon。")
  }
  touch(state) {
    state.version = ++this.version
    this.live.wake(state)
    this.scheduleAgentActivity()
  }
  follow(...args) {
    return this.live.follow(...args)
  }
  async selection(connectionId, modelId, thinking, signal) {
    signal?.throwIfAborted()
    const data = await this.models.store.read()
    const connection = data.connections.find((item) => item.id === connectionId)
    requireValue(connection, "所选模型连接已移除，请重新选择模型。")
    const definition = connection.models.find((item) => item.id === modelId)
    requireValue(definition, "所选模型已移除，请重新选择模型。")
    const presented = await this.models.present(connection, data)
    requireValue(!presented.issue, presented.issue)
    const runtime = await this.models.runtime(connection)
    const model = runtime.getModel(providerId(connection), modelId)
    requireValue(model, "Pi 未找到所选模型，请检查模型配置。")
    const levels = model.reasoning ? getSupportedThinkingLevels(model) : ["off"]
    requireValue(
      levels.includes(thinking),
      "所选模型不支持此思考等级，请重新选择。"
    )
    signal?.throwIfAborted()
    return { connection, model, runtime, thinking }
  }
  safeHistory(manager, history = {}) {
    return this.pi_history.safeHistory(manager, history)
  }
  historyNotice(manager) {
    return this.pi_history.historyNotice(manager)
  }
  fileManager(record, persistent = false) {
    return this.pi_history.fileManager(record, persistent)
  }
  async restore(record, selected, signal) {
    const existing = this.active.get(record.id)
    if (existing) {
      if (
        existing.historyError ||
        (!existing.entry.busy && this.persistence.get(existing.manager)?.error)
      ) {
        existing.unsubscribe?.()
        existing.session?.dispose()
        existing.session = undefined
        this.sessions.detachRuntime(existing.record.id, existing.entry)
        existing.manager = await this.fileManager(record)
        try {
          await this.queue.reconcile(existing)
        } catch (error) {
          queueFailure(
            existing,
            error,
            "历史已读取，但待处理消息状态未能保存。请检查文件占用后重新读取。"
          )
        }
        existing.historyError = undefined
      }
      if (!existing.entry.busy && this.queue.hasStorageFailure(existing)) {
        try {
          await this.queue.reconcile(existing)
        } catch (error) {
          queueFailure(
            existing,
            error,
            "历史已读取，但待处理消息状态未能保存。请检查文件占用后重新读取。"
          )
        }
      }
      if (selected && !existing.session)
        await this.activate(existing, selected, signal)
      await this.controls.load(existing)
      return existing
    }
    // Reading a transcript must not choose a fallback model, require a surviving
    // workspace, or rewrite the file. A live agent is attached only for sending.
    const manager = await this.fileManager(record)
    const state = {
      record,
      manager,
      entry: { busy: false },
      version: ++this.version,
      pending: undefined,
      toolProgress: new Map(),
      run: undefined,
      stopRequested: false,
      stoppedToolIds: new Set(),
      stoppedToolCalls: new Set(),
      phase: record.status,
      error: record.lastError || "",
      issue: record.lastError
        ? publicFailure(new Error(record.lastError), "conversationRead").issue
        : undefined,
      queueIssue: undefined,
      requests: new Map(),
      inputAccepted: false,
      runtime: undefined,
      compactionActive: false,
      recoveredContext: undefined,
      notice: undefined,
    }
    await this.queue.load(state)
    state.permission = await this.permissions.read(record.id, signal)
    state.inputAccepted = acceptedInput(manager, record.lastRequestId)
    for (const item of manager.getEntries()) {
      if (
        item.type === "custom" &&
        item.customType === "moon-run-result" &&
        item.data?.runId === record.runId &&
        item.data.statistics
      ) {
        try {
          assertSchema(schemas.ConversationStatistics, item.data.statistics)
          state.recoveredStatistics = item.data.statistics
        } catch {
          /* Optional metrics never prevent history recovery. */
        }
      }
      if (
        item.type === "custom" &&
        item.customType === "moon-run-result" &&
        item.data?.runId === record.runId &&
        record.status === "idle" &&
        item.data.phase === "interrupted"
      )
        state.phase = "interrupted"
      if (
        item.type === "custom" &&
        item.customType === "moon-run-result" &&
        item.data?.runId === record.runId &&
        item.data.notice
      )
        state.notice = item.data.notice
      if (
        item.type === "custom" &&
        item.customType === "moon-run-result" &&
        item.data?.runId === record.runId &&
        item.data.error === record.lastError
      ) {
        const issue = restoredIssue(item.data.issue)
        if (issue) {
          state.issue = issue
          if (typeof item.data.issueEntryId === "string")
            state.issueEntryId = item.data.issueEntryId
        }
      }
      if (
        item.type === "custom" &&
        item.customType === "moon-request" &&
        item.data?.clientRequestId
      )
        state.requests.set(item.data.clientRequestId, item.data)
      // Statistics are stored in the authoritative Pi file, never in a parallel
      // transcript. A later compaction invalidates pre-compaction usage.
      if (item.type === "compaction")
        state.recoveredContext = {
          contextState: {
            status: "awaiting-response",
            observedAt: item.timestamp,
            reason: "历史已压缩，等待下一次模型回复更新上下文统计。",
          },
        }
      if (
        item.type === "custom" &&
        item.customType === "moon-context-usage" &&
        item.data?.modelId === record.modelId
      )
        state.recoveredContext = item.data.feedback
    }
    if (record.lastRequestId && !state.requests.has(record.lastRequestId))
      state.requests.set(record.lastRequestId, {
        clientRequestId: record.lastRequestId,
        fingerprint: record.lastRequestFingerprint,
        runId: record.runId,
      })
    const receipt = record.lastRequestId
      ? await this.store.request(record.id, record.lastRequestId, signal)
      : undefined
    if (receipt?.status === "handled") {
      state.inputDisposition = "handled"
      state.notice = this.handledNotice(receipt.runId, receipt.updatedAt)
    }
    if (
      !state.inputAccepted &&
      !(await this.queue.findRequest(
        record.id,
        record.lastRequestId,
        state.queue
      ))
    ) {
      if (receipt?.status === "started") {
        state.issue = {
          code: "result_unknown",
          summary:
            "原请求已进入启动阶段，但接受结果尚未确认。请核对原请求，不要重复发送。",
          recovery: "check",
          severity: "warning",
        }
        state.error = state.issue.summary
      } else if (receipt?.status === "rejected") {
        state.issue = {
          ...restoredIssue(receipt.issue),
          code: "request_not_accepted",
          summary: receipt.issue?.summary || "原请求未被接受，原输入保留。",
          recovery: "none",
          severity: "warning",
        }
        state.error = state.issue.summary
      }
    }
    if (selected) await this.activate(state, selected, signal)
    await this.controls.load(state)
    this.active.set(record.id, state)
    return state
  }
  async activate(state, selected, signal) {
    const record = state.record
    state.permission = await this.permissions.read(record.id, signal)
    const config = await this.sessions.readExclusive(record.id, signal)
    requireValue(config, "此会话缺少工具与指令配置，请打开会话配置后重试。")
    signal?.throwIfAborted()
    if (!state.manager.isPersisted())
      state.manager = await this.fileManager(record, true)
    const session = await this.sessions.create(
      record.cwd,
      config.instructions,
      config.toolIds,
      signal,
      true,
      {
        sessionManager: state.manager,
        modelRuntime: selected.runtime,
        model: selected.model,
        thinking: selected.thinking,
        pluginScope: {
          sessionId: record.id,
          workspaceId: record.workspaceId,
          permissionMode: () => state.permission?.mode,
          uiFor: (id) => this.permissions.ui(state, id),
          clientContext: () => state.clientContext || requestContext(),
          runId: () => state.record.runId,
          occurrence: (toolCallId, toolName) => {
            const call = this.toolExecutionCall(state, { toolCallId, toolName })
            return call
              ? `${state.record.runId}:${call.entryId}:${call.index}`
              : undefined
          },
        },
        extensionFactories: [
          this.nativeInputFactory(state),
          this.permissions.factory(state),
          this.queue.factory(state),
        ],
        uiContext: this.permissions.ui(state),
      }
    )
    if (this.closed) {
      session.dispose()
      this.ensureOpen()
    }
    const runtimeEntry = {
      revision: config.revision,
      session,
      persistent: true,
      busy: false,
    }
    this.sessions.adoptRuntime(record.id, runtimeEntry)
    state.entry = runtimeEntry
    state.session = session
    this.persistence.get(state.manager).beforeInput = (message) => {
      const prompt = state.nativePrompt
      if (prompt?.message === message) {
        state.manager.appendCustomEntry("moon-request", prompt.request)
        // Even a pure Skill needs its original user text on live/read projection.
        state.manager.appendCustomEntry("moon-materials", {
          clientRequestId: prompt.request.clientRequestId,
          text: prompt.text,
          materials: prompt.materials,
        })
        return { nativePrompt: prompt }
      }
      return this.queue.beforeInput(state, message)
    }
    this.persistence.get(state.manager).onInput = (_message, input) => {
      if (!input?.nativePrompt) this.queue.afterInput(state, input)
      if (state.nativePrompt && input?.nativePrompt !== state.nativePrompt)
        return
      if (!state.entry.busy) return
      state.inputAccepted = true
      const prompt = input?.nativePrompt
      if (prompt?.uploadUse) {
        prompt.uploadAcceptance = prompt.uploadUse
          .confirm()
          .catch((error) => {
            prompt.uploadUseError = error
          })
          .finally(() => {
            state.acceptedResolve?.()
            this.touch(state)
          })
      } else state.acceptedResolve?.()
      this.touch(state)
    }
    state.unsubscribe = session.subscribe((event) => this.event(state, event))
  }
  handledNotice(runId, occurredAt = new Date().toISOString()) {
    return {
      kind: "input-handled",
      message:
        "插件已处理此次输入，未生成本次用户消息。请查看插件反馈；不要重复发送。",
      occurredAt,
      runId,
    }
  }
  nativeInputFactory(state) {
    return (pi) => {
      pi.on("before_agent_start", (event) => {
        // Pi 1.2+ also emits this event for extension-triggered custom runs.
        // Materials belong to the pending user prompt, not that custom run.
        if (event.messageType !== "user") return
        const prompt = state.nativePrompt
        if (!prompt?.context || prompt.contextConsumed) return
        prompt.contextConsumed = true
        return {
          message: {
            customType: "moon-input-material-context",
            content: prompt.context,
            display: false,
          },
        }
      })
      pi.on("message_start", (event) => {
        const prompt = state.nativePrompt
        if (prompt?.started && !prompt.message && event.message.role === "user")
          prompt.message = event.message
      })
    }
  }
  /** Read existing acceptance evidence without acquiring the session lock. */
  async uploadAdoption(pending, materialId) {
    try {
      identity(pending.sessionId)
      const queue = await this.queue.document(pending.sessionId)
      if (pending.kind === "queue-edit") {
        const item = await this.queue.findItem(
          pending.sessionId,
          pending.itemId,
          queue
        )
        const accepted =
          item &&
          ((pending.clientEditId &&
            item.editRequestId === pending.clientEditId &&
            item.editBaseRevision === pending.baseRevision) ||
            item.materials.some((material) => material.id === materialId))
        if (accepted) return "accepted"
        if (
          item &&
          pending.ownerEpoch !== this.epoch &&
          queue.revision === pending.baseRevision
        )
          return "rejected"
        return "unknown"
      }
      identity(pending.clientRequestId)
      if (
        await this.queue.findRequest(
          pending.sessionId,
          pending.clientRequestId,
          queue
        )
      )
        return "accepted"
      const record = await this.store.get(pending.sessionId)
      if (record?.sessionFile) {
        const manager = await this.fileManager(record, false)
        if (acceptedInput(manager, pending.clientRequestId)) return "accepted"
      }
      const receipt = await this.store.request(
        pending.sessionId,
        pending.clientRequestId
      )
      if (receipt?.status === "handled") return "accepted"
      if (
        receipt?.status === "rejected" ||
        (receipt?.status === "preparing" && receipt.ownerEpoch !== this.epoch)
      )
        return "rejected"
    } catch {
      /* Damaged or absent evidence is not permission to delete. */
    }
    return "unknown"
  }
  toolHistory(branch) {
    return this.conversation_transcript.toolHistory(branch)
  }
  toolExecutionCall(state, event, starting = false) {
    return this.conversation_transcript.toolExecutionCall(
      state,
      event,
      starting
    )
  }
  event(state, event) {
    return this.conversation_events.event(state, event)
  }
  executionEvent(state, event) {
    return this.conversation_events.executionEvent(state, event)
  }
  contextFeedback(state) {
    return this.conversation_transcript.contextFeedback(state)
  }
  cancellations(state, branch, history) {
    return this.conversation_transcript.cancellations(state, branch, history)
  }
  transcript(state) {
    return this.conversation_transcript.transcript(state)
  }
  snapshot(state) {
    const record = state.record
    const slash = record.modelId.indexOf("/")
    const snapshot = {
      id: record.id,
      title: record.title,
      workspaceId: record.workspaceId,
      cwd: record.cwd,
      version: state.version,
      epoch: this.epoch,
      clientRequestId: record.lastRequestId || "",
      inputAccepted: state.inputAccepted,
      ...(state.inputDisposition
        ? { inputDisposition: state.inputDisposition }
        : {}),
      runId: record.runId || "",
      canContinue: this.canContinue(state),
      phase: state.phase,
      modelId: record.modelId,
      connectionId: slash < 0 ? "" : record.modelId.slice(0, slash),
      providerModelId: slash < 0 ? "" : record.modelId.slice(slash + 1),
      thinking: record.thinking || "off",
      error: state.error || "",
      ...(state.issue ? { issue: state.issue } : {}),
      ...(state.issueEntryId ? { issueEntryId: state.issueEntryId } : {}),
      messages: this.transcript(state),
      permission: state.permission || {
        sessionId: record.id,
        mode: "workspace",
        revision: 0,
      },
      approvals: this.permissions.pendingFor(record.id),
      statistics: conversationStatistics(state),
      ...(state.command ? { command: state.command } : {}),
      pluginUi: Object.entries(state.pluginUi || {}).map(
        ([pluginId, value]) => ({
          pluginId,
          lines: [
            ...(value.notices || []),
            ...Object.values(value.statuses || {}),
            ...Object.values(value.widgets || {}).flat(),
          ],
        })
      ),
      ...(state.extensionNotifications?.length
        ? { extensionNotifications: state.extensionNotifications }
        : {}),
      queue: this.queue.snapshot(state),
      ...(state.queueError
        ? {
            queueError: state.queueError,
            queueIssue:
              state.queueIssue ||
              storageIssue(
                new Error(state.queueError),
                "conversationRead",
                state.queueError,
                "queue_storage"
              ),
          }
        : {}),
      ...this.controls.projection(state),
      ...(record.lineage ? { lineage: record.lineage } : {}),
      ...(state.phase === "running" && state.runtime
        ? { runtime: state.runtime }
        : {}),
      ...(state.notice ? { notice: state.notice } : {}),
      ...(this.historyNotice(state.manager)
        ? { historyNotice: this.historyNotice(state.manager) }
        : {}),
      ...this.contextFeedback(state),
    }
    return this.live.remember(state, snapshot)
  }
  canContinue(state) {
    return this.conversation_transcript.canContinue(state)
  }
  lastStopReason(state) {
    return this.conversation_transcript.lastStopReason(state)
  }
  async prepareMedia(state, signal, retryFailed = false) {
    if (!this.models.materials?.captureImage) return
    state.mediaReferences ||= new WeakMap()
    state.mediaTasks ||= new WeakMap()
    const pending = []
    const entries = state.manager.getBranch()
    const source = entries
      .filter(
        (entry) =>
          entry.type === "message" &&
          ["assistant", "toolResult"].includes(entry.message.role)
      )
      .map((entry) => entry.message)
    if (state.pending) source.push(state.pending)
    for (const message of source) {
      for (const [index, part] of (Array.isArray(message.content)
        ? message.content
        : []
      ).entries()) {
        if (part.type !== "image") continue
        const reference = state.mediaReferences.get(part)
        if (
          reference &&
          !(retryFailed && reference.status === "failed" && reference.retryable)
        )
          continue
        let task = state.mediaTasks.get(part)
        if (!task) {
          task = this.models.materials
            .captureImage(
              state.record.cwd,
              `Pi-${message.role}-${message.timestamp}-${index}`,
              part.mimeType,
              part.data,
              signal
            )
            .then((result) => {
              const previous = state.mediaReferences.get(part)
              state.mediaReferences.set(part, result)
              if (JSON.stringify(previous) !== JSON.stringify(result))
                this.touch(state)
            })
          state.mediaTasks.set(part, task)
          task.finally(() => state.mediaTasks.delete(part)).catch(() => {})
        }
        pending.push(task)
      }
    }
    await Promise.all(pending)
  }
  // 正文搜索：不 restore Pi 会话，直接对 JSONL 行扫描文本与思考字段；
  // 单行/单文件损坏只跳过自身，不阻断其余结果。
  async search({ query, workspaceId, archived = "hide" } = {}, signal) {
    if (typeof query !== "string") throw new Error("搜索关键词无效。")
    const sanitized = query.replaceAll("\u0000", "").slice(0, 500)
    if (sanitized.trim().length < 1) throw new Error("搜索关键词无效。")
    if (archived !== "hide" && archived !== "all" && archived !== "only")
      throw new Error("归档过滤无效。")
    const term = sanitized.trim().toLocaleLowerCase()
    const records = await this.store.list({ workspaceId, archived }, signal)
    const items = []
    let hasMore = false
    for (const record of records) {
      signal?.throwIfAborted()
      if (!record.sessionFile) continue
      let snippet
      try {
        snippet = await searchSessionFile(record.sessionFile, term, signal)
      } catch (error) {
        if (error?.name === "AbortError") throw error
        continue
      }
      if (!snippet) continue
      if (items.length >= 20) {
        hasMore = true
        break
      }
      items.push({ conversationId: record.id, snippet })
    }
    return { items, hasMore }
  }

  async read(sessionId, _afterVersion, signal) {
    identity(sessionId)
    return this.sessions.exclusive(sessionId, async () => {
      this.ensureOpen()
      signal?.throwIfAborted()
      const record = await this.store.get(sessionId, signal)
      requireValue(record, "会话不存在。")
      const state = await this.restore(record, undefined, signal)
      await this.prepareMedia(state, signal, _afterVersion === undefined)
      return this.snapshot(state)
    })
  }
  async readReceipt(sessionId, clientRequestId, signal) {
    identity(sessionId)
    identity(clientRequestId)
    return this.sessions.exclusive(sessionId, async () => {
      this.ensureOpen()
      signal?.throwIfAborted()
      const receipt = await this.store.request(
        sessionId,
        clientRequestId,
        signal
      )
      const record = await this.store.get(sessionId, signal)
      const result = (state, issue) => ({
        sessionId,
        clientRequestId,
        state,
        ...(issue ? { issue } : {}),
      })
      let state
      if (record) {
        state = await this.restore(record, undefined, signal)
        if (
          await this.queue.findRequest(sessionId, clientRequestId, state.queue)
        )
          return result("accepted")
        // Pi may have appended to its in-memory tree before a failing write.
        // Read disk rather than that uncertain tree when persistence failed.
        const manager = this.persistence.get(state.manager)?.error
          ? await this.fileManager(record)
          : state.manager
        if (acceptedInput(manager, clientRequestId)) return result("accepted")
      }
      if (receipt?.status === "handled") return result("handled")
      if (receipt?.status === "rejected")
        return result("rejected", restoredIssue(receipt.issue))
      const interrupted = {
        code: "request_not_accepted",
        summary:
          "原请求尚未接受，准备过程已中断；原输入保留，可以使用新请求重新发送。",
        recovery: "none",
        severity: "warning",
      }
      // A previous host's preparation cannot later execute. A current-host
      // preparing receipt whose rejection write failed remains unknown.
      if (receipt?.status === "preparing" && receipt.ownerEpoch !== this.epoch)
        return result("rejected", interrupted)
      // A committed start without this input's Pi/queue or terminal-ledger
      // evidence remains uncertain, including a readable older history file.
      return result("unknown")
    })
  }
  async runScheduled(run, signal, onProgress) {
    const { sessionId, clientRequestId, definition } = run
    let startError
    try {
      const currentPermission = run.projectRun
        ? await this.permissions.read(sessionId, signal)
        : { mode: undefined, revision: 0 }
      if (run.projectRun && currentPermission.mode === "read-only")
        definition.permissionMode = "read-only"
      if (currentPermission.mode !== definition.permissionMode) {
        await this.permissions.set(
          sessionId,
          definition.permissionMode,
          currentPermission.revision,
          signal
        )
      }
      const snapshot = await this.start(
        {
          sessionId,
          workspaceId: definition.workspaceId,
          clientRequestId,
          text: definition.prompt,
          connectionId: definition.connectionId,
          modelId: definition.modelId,
          thinking: definition.thinking,
          scheduledTitle: definition.name,
          ...(run.projectRun
            ? {
                projectRun: {
                  permissionMode: definition.permissionMode,
                  onStart: (conversationRunId) =>
                    onProgress({
                      status: "running",
                      sessionAvailable: true,
                      conversationRunId,
                      permissionMode: definition.permissionMode,
                    }),
                },
              }
            : {}),
          mode: "send",
          materials: Array.isArray(definition.materials)
            ? definition.materials
            : [],
        },
        signal
      )
      const state = this.active.get(sessionId)
      const task = state?.record.runId === snapshot.runId ? state : undefined
      if (
        !run.projectRun &&
        task &&
        (task.inputAccepted || task.inputDisposition === "handled")
      )
        onProgress({
          status: "running",
          sessionAvailable: true,
          conversationRunId: snapshot.runId,
        })
      await task?.run
    } catch (error) {
      startError = error
      const task = this.active.get(sessionId)
      if (run.projectRun && task?.record.lastRequestId !== clientRequestId) {
        const receipt = await this.store.request(sessionId, clientRequestId)
        if (!receipt && error?.issue?.code !== "result_unknown")
          return {
            status: signal.aborted ? "interrupted" : "failed",
            issue: publicFailure(error, "conversationSend").issue,
          }
      } else await task?.run
    }
    return this.scheduledOutcome(run, startError, signal.aborted)
  }

  // Recover the original turn from the existing receipt and Pi history without
  // restoring an Agent or resending its input.
  async scheduledOutcome(run, startError, cancelled = false) {
    const { sessionId, clientRequestId } = run
    const [receipt, record] = await Promise.all([
      this.store.request(sessionId, clientRequestId),
      this.store.get(sessionId),
    ])
    const conversationRunId =
      run.conversationRunId ||
      receipt?.runId ||
      (record?.lastRequestId === clientRequestId ? record.runId : undefined)
    const result = {
      sessionAvailable: Boolean(record),
      ...(conversationRunId && { conversationRunId }),
    }
    if (receipt?.status === "rejected")
      return {
        ...result,
        status: cancelled ? "interrupted" : "failed",
        issue: restoredIssue(receipt.issue),
      }
    if (record?.sessionFile && conversationRunId) {
      let manager
      try {
        manager = await this.fileManager(record)
      } catch (error) {
        return {
          ...result,
          status: "unknown",
          issue: publicFailure(error, "conversationRead").issue,
        }
      }
      const terminal = manager
        .getEntries()
        .findLast(
          (item) =>
            item.type === "custom" &&
            item.customType === "moon-run-result" &&
            item.data?.runId === conversationRunId
        )
      const accepted =
        receipt?.status === "handled" || acceptedInput(manager, clientRequestId)
      if (
        accepted &&
        terminal &&
        ["completed", "failed", "interrupted"].includes(terminal.data.phase)
      )
        return {
          ...result,
          status: terminal.data.phase,
          ...(terminal.data.issue && {
            issue: restoredIssue(terminal.data.issue),
          }),
        }
      if (accepted) return { ...result, status: "interrupted" }
    }
    if (
      receipt?.status === "started" ||
      receipt?.status === "handled" ||
      record?.sessionFile
    )
      return {
        ...result,
        status: "unknown",
        issue: operationError(
          "result_unknown",
          "无法确认原会话的执行结果，请打开会话核对。",
          "check"
        ).issue,
      }
    if (startError && startError.name !== "AbortError")
      return {
        ...result,
        status: "failed",
        issue: publicFailure(startError, "conversationSend").issue,
      }
    return { ...result, status: "interrupted" }
  }

  async send(
    sessionId,
    workspaceId,
    clientRequestId,
    text,
    connectionId,
    modelId,
    thinking,
    materials = [],
    signal,
    delivery = "followUp"
  ) {
    // Compatibility for direct callers written before message materials existed.
    if (materials instanceof AbortSignal) {
      signal = materials
      materials = []
    }
    identity(sessionId)
    identity(workspaceId)
    identity(clientRequestId)
    requireValue(
      typeof text === "string" &&
        (text.trim() || materials.length) &&
        text.length <= 100000,
      "请输入不超过 100000 字的消息。"
    )
    return this.start(
      {
        sessionId,
        workspaceId,
        clientRequestId,
        text,
        connectionId,
        modelId,
        thinking,
        materials,
        mode: "send",
        delivery,
      },
      signal
    )
  }
  async retry(
    sessionId,
    clientRequestId,
    connectionId,
    modelId,
    thinking,
    signal
  ) {
    identity(sessionId)
    identity(clientRequestId)
    return this.start(
      {
        sessionId,
        clientRequestId,
        text: continuation,
        connectionId,
        modelId,
        thinking,
        mode: "retry",
      },
      signal
    )
  }
  start(input, signal) {
    requireValue(!this.maintenanceFrozen, "Moon 正在维护，不能开始新执行。")
    return this.conversation_run.start(input, signal)
  }
  run(state, input) {
    return this.conversation_run.run(state, input)
  }
  async stop(sessionId, runId, signal) {
    identity(sessionId)
    identity(runId)
    return this.sessions.exclusive(sessionId, async () => {
      this.ensureOpen()
      const record = await this.store.get(sessionId, signal)
      requireValue(record, "会话不存在。")
      const state = await this.restore(record, undefined, signal)
      requireValue(
        state.record.runId === runId,
        "此运行已经变化，请重新读取对话。"
      )
      if (!state.entry.busy || state.stopRequested) return this.snapshot(state)
      signal?.throwIfAborted()
      try {
        await this.queue.pause(state)
      } catch (error) {
        state.queue.paused = true
        queueFailure(
          state,
          error,
          "待处理消息状态未能保存，消息保留；正在停止当前执行。"
        )
      }
      state.record = await this.store.update(
        sessionId,
        { status: "stopping" },
        signal
      )
      state.stopRequested = true
      state.stoppedToolIds = new Set(
        [...state.toolProgress.values()]
          .filter((progress) => progress.status === "running")
          .map((progress) => progress.toolCallId)
      )
      state.stoppedToolCalls = new Set(
        [...state.toolProgress]
          .filter(([, progress]) => progress.status === "running")
          .map(([key]) => key)
      )
      state.phase = "stopping"
      this.permissions.cancel(state)
      state.runtime = undefined
      state.compactionActive = false
      this.touch(state)
      // abort() waits for Pi settlement; keep the transport request short.
      void state.session.abort().catch((error) => {
        state.issue = {
          ...publicFailure(error, "conversationStop").issue,
          code: "run_stop_failed",
          summary: "暂时无法确认执行已停止，请检查会话状态。",
          recovery: "reload",
        }
        state.error = state.issue.summary
        this.touch(state)
      })
      return this.snapshot(state)
    })
  }
  /** 待决工作摘要端口（G01）：运行/审批未决时返回 true；外部不读内部状态。 */
  hasPendingWork(tools) {
    for (const state of this.active.values()) {
      const names = tools && state.entry?.session?.getActiveToolNames()
      if (names && !names.some((name) => tools.has(name))) continue
      if (
        state.entry?.busy ||
        state.controlBusy ||
        state.phase === "running" ||
        state.phase === "stopping" ||
        this.permissions.pendingFor(state.record?.id).length
      )
        return true
    }
    return false
  }

  /** 桌面浮窗只读活动摘要。 */
  /** @param {string} runId @param {"succeeded" | "failed" | "cancelled"} outcome @param {any} [state] @param {any} [content] */
  publishRunFinished(runId, outcome, state, content) {
    if (!this.runFinishedListeners.size) return
    const raw =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .filter(
                (block) =>
                  block?.type === "text" && typeof block.text === "string"
              )
              .map((block) => block.text)
              .join("\n")
          : ""
    const withoutTags = raw
      .replace(
        /<(thought|thinking|details|summary)\b[^>]*>[\s\S]*?<\/\1>/gi,
        " "
      )
      .replace(/<\/?[a-z_][a-z0-9_-]*(?:\s+[^>]*)?>/gi, " ")
    const cleaned = withoutTags
      .replace(/```[\s\S]*?```/g, " ")
      .split(/\r?\n/)
      .map((line) =>
        line
          .replace(
            /^\s{0,3}(?:#{1,6}\s+|>\s*(?:\[![A-Z]+\]\s*)?|[-*+]\s+|\d+\.\s+)/,
            ""
          )
          .replace(/^\s*[-*_]{3,}\s*$/, "")
          .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/`([^`]+)`/g, "$1")
          .replace(/(\*\*|__|\*|_|~~)/g, "")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
    const lastAssistantPreview =
      outcome !== "succeeded"
        ? ""
        : cleaned.length > 240
          ? cleaned.slice(0, 239) + "…"
          : cleaned
    const nativeSessionId = state?.record?.id || undefined
    const event = Object.freeze({
      eventId: randomUUID(),
      runId,
      outcome,
      finishedAt: Date.now(),
      ...(nativeSessionId
        ? {
            sessionId: `moon:${nativeSessionId}`,
            nativeSessionId,
          }
        : {}),
      ...(state?.record?.title ? { title: String(state.record.title) } : {}),
      ...(state?.record?.cwd ? { cwd: String(state.record.cwd) } : {}),
      ...(lastAssistantPreview ? { lastAssistantPreview } : {}),
    })
    for (const listener of this.runFinishedListeners) {
      try {
        listener(event)
      } catch {
        // A desktop observer cannot change a committed run outcome.
      }
    }
  }

  onAgentRunFinished(listener) {
    this.runFinishedListeners.add(listener)
    return () => this.runFinishedListeners.delete(listener)
  }

  onAgentActivityChange(listener) {
    this.activityListeners.add(listener)
    return () => this.activityListeners.delete(listener)
  }

  scheduleAgentActivity() {
    if (this.activityScheduled || !this.activityListeners.size) return
    this.activityScheduled = true
    queueMicrotask(() => {
      this.activityScheduled = false
      if (!this.activityListeners.size) return
      const summary = this.petActivitySummary()
      const key = JSON.stringify(summary)
      if (key === this.lastActivityKey) return
      this.lastActivityKey = key
      for (const listener of this.activityListeners) {
        try {
          listener(summary)
        } catch {
          // A desktop observer does not own conversation progress.
        }
      }
    })
  }

  async petProjectDirectory(recent = false) {
    let latest
    for (const state of this.active.values()) {
      if (
        !state.record?.cwd ||
        !(
          state.entry?.busy ||
          state.controlBusy ||
          state.phase === "running" ||
          state.phase === "stopping"
        )
      )
        continue
      if (!latest || state.record.updatedAt > latest.updatedAt)
        latest = state.record
    }
    if (latest || !recent) return latest?.cwd
    for (const item of await this.store.list()) {
      if (!latest || item.updatedAt > latest.updatedAt) latest = item
    }
    return latest?.cwd
  }

  petActivitySummary() {
    let activeRuns = 0
    let runningTools = 0
    let pendingApprovals = 0
    let failedRuns = 0
    const activeSessions = []
    for (const state of this.active.values()) {
      const pending = this.permissions.pendingFor(state.record?.id).length
      pendingApprovals += pending
      const busy =
        Boolean(state.entry?.busy) ||
        Boolean(state.controlBusy) ||
        state.phase === "running" ||
        state.phase === "stopping"
      let sessionRunningTools = 0
      if (state.toolProgress) {
        for (const progress of state.toolProgress.values()) {
          if (progress?.status === "running") {
            runningTools += 1
            sessionRunningTools += 1
          }
        }
      }
      if (busy) {
        activeRuns += 1
        if (state.record?.id) {
          activeSessions.push({
            sessionId: `moon:${state.record.id}`,
            nativeSessionId: state.record.id,
            title: state.record.title || "",
            cwd: state.record.cwd || "",
            phase:
              pending > 0
                ? "attention"
                : sessionRunningTools > 0
                  ? "working"
                  : "thinking",
            updatedAt: Number(state.record.updatedAt || 0),
          })
        }
      }
      if (state.phase === "failed") failedRuns += 1
    }
    activeSessions.sort((a, b) => b.updatedAt - a.updatedAt)
    const phase =
      pendingApprovals > 0
        ? "attention"
        : runningTools > 0
          ? "working"
          : activeRuns > 0
            ? "thinking"
            : failedRuns > 0
              ? "error"
              : "idle"
    return { phase, activeRuns, runningTools, pendingApprovals, activeSessions }
  }

  maintenanceActivities() {
    return [...this.active]
      .filter(
        ([, state]) =>
          state.entry?.busy ||
          state.controlBusy ||
          state.phase === "running" ||
          state.phase === "stopping"
      )
      .map(([id, state]) => ({
        id,
        kind: "conversation",
        label: state.record.title || "运行中的会话",
        sessionId: id,
        stoppable: true,
      }))
  }

  setMaintenanceFrozen(frozen) {
    this.maintenanceFrozen = frozen
  }

  async stopForMaintenance() {
    await this.controls.close({ strict: true })
    for (const { id } of this.maintenanceActivities()) {
      // 等待发送的原子接受边界结束，不能在runId提交前猜测停止对象。
      await this.sessions.exclusive(id, () => {})
      const state = this.active.get(id)
      if (!state) continue
      if (state.entry?.busy) await this.stop(id, state.record.runId)
      await state.run
      if (state.entry?.busy || state.controlBusy)
        throw operationError(
          "maintenance_unconfirmed",
          "尚不能确认会话已停止。"
        )
    }
  }

  maintenanceCheckpoint() {
    // 返回只读核验能力；私有状态留在领域内，关闭清空Map后仍可核对原保存结果。
    const states = [...this.active.values()]
    return () => {
      if (
        states.some(
          (state) =>
            state.maintenanceSaveError ||
            state.historyError ||
            this.persistence.get(state.manager)?.error
        )
      )
        throw operationError(
          "maintenance_unconfirmed",
          "会话或队列存在未确认保存的内容，请重新启动 Moon 后核对原记录；不会继续迁移或安装。"
        )
    }
  }

  close({ strict = false } = {}) {
    if (this.closing) return this.closing
    this.closed = true
    this.closing = this.closeActive(strict)
    return this.closing
  }
  async closeActive(strict = false) {
    await this.controls.close({ strict })
    const states = [...this.active.values()]
    for (const state of states) this.permissions.cancel(state)
    for (const state of states) this.live.close(state)
    for (const state of states)
      if (state.entry.busy) {
        state.stopRequested = true
        state.stoppedToolIds = new Set(
          [...state.toolProgress.values()]
            .filter((progress) => progress.status === "running")
            .map((progress) => progress.toolCallId)
        )
        state.stoppedToolCalls = new Set(
          [...state.toolProgress]
            .filter(([, progress]) => progress.status === "running")
            .map(([key]) => key)
        )
      }
    await settleResources(
      states.map((state) => state.session?.abort()),
      strict
    )
    await settleResources(
      states.map((state) => state.run),
      strict
    )
    await this.commands.close({ strict })
    for (const state of states) {
      state.unsubscribe?.()
      state.session?.dispose()
    }
    this.active.clear()
    await this.queue.close({ strict })
  }
  queuePending(state) {
    return this.queue.pending(state)
  }
  queueEdit(
    sessionId,
    itemId,
    text,
    revision,
    materials,
    signal,
    clientEditId
  ) {
    return this.queue.edit(
      sessionId,
      itemId,
      text,
      revision,
      materials,
      signal,
      clientEditId
    )
  }
  queueRemove(...args) {
    return this.queue.remove(...args)
  }
  queueMode(...args) {
    return this.queue.mode(...args)
  }
  queueDeliver(...args) {
    return this.queue.deliver(...args)
  }
  queueReceiptRead(...args) {
    return this.queue.readReceipt(...args)
  }
  queueItemRead(...args) {
    return this.queue.readItem(...args)
  }
}

// 正文搜索辅助：提取 JSONL 条目中的文本与思考字段，返回首个命中片段。
const SEARCH_SNIPPET_BEFORE = 50
const SEARCH_SNIPPET_AFTER = 60
function collectSearchTexts(value, sink = []) {
  if (!value || typeof value !== "object") return sink
  if (Array.isArray(value)) {
    for (const item of value) collectSearchTexts(item, sink)
    return sink
  }
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      // 仅收录叙述性字段；标识、类型、路径等键不参与匹配。
      if (key === "text" || key === "thinking") sink.push(item)
    } else if (item) {
      collectSearchTexts(item, sink)
    }
  }
  return sink
}
export async function searchSessionFile(file, term, signal) {
  const needle = term.toLocaleLowerCase()
  const raw = await readFile(file, {
    encoding: "utf8",
    signal,
  })
  for (const line of raw.split("\n")) {
    if (!line) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    for (const text of collectSearchTexts(entry)) {
      const normalized = text.replace(/\s+/g, " ")
      const index = normalized.toLocaleLowerCase().indexOf(needle)
      if (index < 0) continue
      const start = Math.max(0, index - SEARCH_SNIPPET_BEFORE)
      const end = Math.min(
        normalized.length,
        index + term.length + SEARCH_SNIPPET_AFTER
      )
      return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`
    }
  }
  return null
}

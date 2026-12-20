import { createHash, randomUUID } from "node:crypto"
import { readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { operationError } from "./operation-issue.mjs"
import { openTarget, inspectTarget } from "./task-system.mjs"
import { scheduleSchemas } from "./schedule-contract.mjs"

const problem = (summary, code = "task_invalid") =>
  operationError(code, summary, "reload")
const strict = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  additionalProperties: false,
  required,
})
const text = (title) => ({ type: "string", title, minLength: 1 })
const key = (ref) =>
  [ref.provider.kind, ref.provider.id, ref.operation, ref.major].join("/")
const digest = (data) => createHash("sha256").update(data).digest("hex")
const hostActions = Object.entries({
  openApp: "打开应用",
  openFile: "打开文件",
  openFolder: "打开文件夹",
  openUrl: "打开网页",
}).map(([operation, title]) => ({
  ref: { provider: { kind: "host", id: "system" }, operation, major: 1 },
  title,
  effect: "launch",
  unattended: true,
  input: strict(
    {
      target: {
        ...text(
          operation === "openUrl"
            ? "网页地址"
            : operation === "openApp"
              ? "应用或绝对路径"
              : "绝对路径"
        ),
        ...(operation !== "openUrl" && {
          picker: operation === "openFolder" ? "folder" : "file",
        }),
      },
      ...(operation === "openApp" && {
        args: { type: "array", items: { type: "string" }, title: "启动参数" },
        cwd: { ...text("工作目录"), picker: "folder" },
      }),
    },
    ["target"]
  ),
  output: strict({ accepted: { type: "boolean" } }),
}))
const agentProps = scheduleSchemas.ScheduleDefinition.properties
hostActions.push({
  ref: { provider: { kind: "host", id: "agent" }, operation: "run", major: 1 },
  title: "执行 Agent",
  effect: "execute",
  unattended: true,
  input: strict(
    Object.fromEntries(
      Object.entries({
        prompt: "执行指令",
        workspaceId: "工作区 ID",
        connectionId: "连接 ID",
        modelId: "模型 ID",
        thinking: "思考等级",
        permissionMode: "会话权限",
      }).map(([k, title]) => [k, { ...agentProps[k], title }])
    )
  ),
  output: strict({ text: { type: "string" } }),
})

function field(pointer) {
  const name = pointer.slice(1)
  if (
    !/^\/[a-zA-Z0-9_-]+$/.test(pointer) ||
    ["__proto__", "prototype", "constructor"].includes(name)
  )
    throw problem("请选择有效的字段。")
  return name
}

async function inspect(item, args, plugins, signal, trigger) {
  const { entry, meta, descriptor, generation, webGeneration } = item
  const hashes = {
    provider: digest(
      JSON.stringify([
        descriptor,
        entry?.id,
        entry?.backendBuild?.buildId,
        entry?.manifest?.version,
        meta,
      ])
    ),
    configuration: digest(JSON.stringify(entry?.configuration ?? "")),
    input: digest(JSON.stringify(args)),
  }
  const context = {}
  let summary
  if (meta?.pinnedFile) {
    const path = args[meta.pinnedFile]
    if (!path || !isAbsolute(path)) throw problem("请选择脚本的绝对路径。")
    const file = await realpath(path).catch(() => null)
    const info = file && (await stat(file).catch(() => null))
    if (!info?.isFile() || info.size > 8 * 1024 * 1024)
      throw problem("脚本不存在或超过 8 MiB。")
    context.filePin = {
      path: file,
      sha256: digest(await readFile(file, { signal })),
    }
    hashes.file = digest(JSON.stringify(context.filePin))
  }
  if (meta?.preflight) {
    const response = await plugins.call(
      entry.id,
      descriptor.ref.operation,
      JSON.stringify(meta.preflight === "environment" ? {} : args),
      undefined,
      generation,
      webGeneration,
      signal,
      {
        entry,
        major: descriptor.ref.major,
        preflight: true,
        context: { ...context, trigger, phase: "preflight" },
      }
    )
    const checked = JSON.parse(response.payload)
    context.fingerprint = checked.fingerprint
    summary = checked.summary
    hashes.environment = context.fingerprint
  } else if (
    descriptor.ref.provider.kind === "host" &&
    descriptor.ref.provider.id === "system"
  ) {
    hashes.environment = digest(
      await inspectTarget(descriptor.ref.operation, args, signal)
    )
  }
  return { hashes, context, summary }
}

function compare(expected, actual, label) {
  for (const [field, reason] of Object.entries({
    provider: "插件版本、构建或动作",
    configuration: "插件配置",
    input: "固定参数",
    file: "脚本路径或内容",
    environment: "运行环境或启动目标",
  })) {
    if (actual[field] !== expected?.[field])
      throw problem(
        label + reason + "已变化，请重新核对并保存。",
        "action_incompatible"
      )
  }
}

export class TaskActions {
  constructor(plugins) {
    this.plugins = plugins
    this.locks = new Set()
  }

  async catalog() {
    const items = new Map(
      hostActions.map((descriptor) => [key(descriptor.ref), { descriptor }])
    )
    const ambiguous = new Set()
    for (const entry of await this.plugins.taskProviders()) {
      for (const [operation, spec] of Object.entries(
        entry.application.operations ?? {}
      )) {
        const meta = spec.action
        if (!meta || spec.toolOnly || spec.scope === "session") continue
        const ref = {
          provider: {
            kind: "plugin",
            id: entry.declaredId || entry.manifest.id || entry.id,
          },
          operation,
          major: meta.major,
        }
        const id = key(ref)
        if (items.has(id)) ambiguous.add(id)
        items.set(id, {
          entry,
          meta,
          generation: entry.generation,
          webGeneration: entry.webGeneration,
          descriptor: {
            ref,
            title: meta.title,
            effect: meta.effect,
            unattended: meta.unattended,
            input:
              meta.preflight === true || meta.pinnedFile
                ? {
                    ...spec.input,
                    properties: Object.fromEntries(
                      Object.entries(spec.input.properties).map(
                        ([name, field]) => [name, { ...field, fixed: true }]
                      )
                    ),
                  }
                : spec.input,
            output: spec.output,
          },
        })
      }
    }
    for (const id of ambiguous) items.delete(id)
    return items
  }

  async prepare(
    steps,
    automatic,
    ports,
    signal,
    trigger = automatic ? "scheduled" : "manual"
  ) {
    if (!steps.length || Buffer.byteLength(JSON.stringify(steps)) > 512 * 1024)
      throw problem("任务需要至少一个步骤，配置总量不能超过 512 KiB。")
    const { validatePluginValue } = await import("./plugin-helpers.mjs")
    const catalog = steps.some((s) => s.action.provider.kind === "plugin")
      ? await this.catalog()
      : new Map(
          hostActions.map((descriptor) => [key(descriptor.ref), { descriptor }])
        )
    const previous = new Map(),
      plan = []
    for (const step of steps) {
      signal?.throwIfAborted()
      const item = catalog.get(key(step.action))
      if (!item)
        throw problem(
          "第 " +
            (plan.length + 1) +
            " 步 " +
            step.action.provider.id +
            "/" +
            step.action.operation +
            " 不可用，请检查插件是否启用及版本是否匹配。",
          "action_unavailable"
        )
      const { descriptor: d } = item
      if (previous.has(step.id)) throw problem("步骤标识重复。")
      if (automatic && !d.unattended) throw problem("此动作仅可手动执行。")
      const targets = new Set()
      for (const { target, source } of step.bindings) {
        const name = field(target),
          from = previous.get(source.stepId)?.output.properties[
            field(source.path)
          ]
        const dest = d.input.properties[name]
        if (
          dest?.fromOperation &&
          (previous.get(source.stepId)?.ref.provider.id !== d.ref.provider.id ||
            previous.get(source.stepId)?.ref.operation !== dest.fromOperation)
        )
          throw problem("请选择同一插件中打开页面步骤的输出。")
        if (
          !from ||
          !dest ||
          from.type !== dest.type ||
          targets.has(name) ||
          Object.hasOwn(step.args, name)
        )
          throw problem("步骤引用无效，请检查顺序、类型及重复参数。")
        if (
          (d.ref.provider.kind === "host" &&
            !(d.ref.provider.id === "agent" && name === "prompt")) ||
          item.meta?.pinnedFile ||
          item.meta?.preflight === true ||
          dest.fixed === true
        )
          throw problem("目标与执行权限必须在保存时固定。")
        targets.add(name)
      }
      for (const [name, fieldSchema] of Object.entries(d.input.properties)) {
        if (fieldSchema.fromOperation && !targets.has(name))
          throw problem("请绑定前序步骤返回的页面引用。")
      }
      const partial = {
        ...d.input,
        required: (d.input.required ?? []).filter((k) => !targets.has(k)),
      }
      try {
        validatePluginValue(partial, step.args)
      } catch {
        throw problem(
          "请检查第 " +
            (plan.length + 1) +
            " 步「" +
            d.title +
            "」的必填参数与类型。"
        )
      }
      if (!item.entry && d.ref.provider.id === "agent")
        await ports.validate(step.args, signal)
      previous.set(step.id, d)
      const label = "第 " + (plan.length + 1) + " 步「" + d.title + "」"
      try {
        const { hashes, summary } = await inspect(
          item,
          step.args,
          this.plugins,
          signal,
          trigger
        )
        plan.push({ ...item, step, label, summary, seal: hashes })
      } catch (error) {
        throw problem(
          label + (error.issue?.summary ?? "检查失败，请核对执行环境。")
        )
      }
    }
    return plan
  }

  async confirm(steps, automatic, ports, signal, expected) {
    const plan = await this.prepare(steps, automatic, ports, signal)
    plan.forEach((item, index) =>
      compare(expected[index], item.seal, item.label)
    )
  }

  async execute(run, ports, signal, checkpoint, progress) {
    const outputs = new Map(),
      resources = [],
      releases = []
    let sent = false,
      current,
      agentResult,
      bytes = 0
    try {
      const { validatePluginValue } = await import("./plugin-helpers.mjs")
      const plan = await this.prepare(
        run.definition.steps,
        run.trigger !== "manual",
        ports,
        signal,
        run.trigger
      )
      plan.forEach((item, i) => compare(run.seals?.[i], item.seal, item.label))
      for (const resource of new Set(
        plan
          .map((p) => p.meta?.resource)
          .filter((r) => r === "desktop" || r === "browser")
      )) {
        if (this.locks.has(resource))
          throw problem("自动化资源正在使用，请稍后重试。", "task_busy")
        this.locks.add(resource)
        resources.push(resource)
      }
      for (const app of new Set(plan.map((p) => p.entry?.application))) {
        if (app?.retainForTask) releases.push(app.retainForTask(run.id))
      }
      for (const item of plan) {
        const { descriptor: d, step, entry, generation, webGeneration } = item
        const args = { ...step.args }
        for (const { target, source } of step.bindings) {
          const output = outputs.get(source.stepId),
            name = field(source.path)
          if (!output || !Object.hasOwn(output, name))
            throw problem("前序步骤没有返回所需字段。")
          args[field(target)] = output[name]
        }
        try {
          validatePluginValue(d.input, args)
        } catch {
          throw problem("上一步输出不符合动作输入要求。")
        }
        signal.throwIfAborted()
        const context = {
          runId: run.id,
          taskId: run.taskId,
          taskRevision: run.taskRevision,
          stepId: step.id,
          attemptId: randomUUID(),
          outputReferenced: plan.some(({ step: other }) =>
            other.bindings.some(({ source }) => source.stepId === step.id)
          ),
          trigger: run.trigger,
        }
        const agent = !entry && d.ref.provider.id === "agent"
        progress({ status: "running" })
        const identity = agent
          ? { sessionId: randomUUID(), clientRequestId: randomUUID() }
          : {}
        current = {
          stepId: step.id,
          title: d.title,
          status: "running",
          startedAt: new Date().toISOString(),
          finishedAt: null,
        }
        await checkpoint(current, identity)
        signal.throwIfAborted()
        const checked = await inspect(
          item,
          step.args,
          this.plugins,
          signal,
          run.trigger
        ).catch((error) => {
          throw problem(
            item.label + (error.issue?.summary ?? "检查失败，请重新核对。")
          )
        })
        compare(item.seal, checked.hashes, item.label)
        Object.assign(context, checked.context)
        signal.throwIfAborted()
        sent = true
        let result
        if (entry) {
          const response = await this.plugins.call(
            entry.id,
            d.ref.operation,
            JSON.stringify(args),
            undefined,
            generation,
            webGeneration,
            signal,
            { entry, major: d.ref.major, context }
          )
          result = JSON.parse(response.payload)
        } else if (agent) {
          const child = {
            ...identity,
            definition: { ...args, name: run.definition.name },
          }
          let activeId
          const stop = () => {
            if (activeId)
              void ports.stopAgent(identity.sessionId, activeId).catch(() => {})
          }
          signal.addEventListener("abort", stop, { once: true })
          try {
            agentResult = await ports.execute(child, signal, (value) => {
              activeId = value.conversationRunId
              progress(value)
              if (signal.aborted) stop()
            })
          } finally {
            signal.removeEventListener("abort", stop)
          }
          if (agentResult.status !== "completed") {
            current.status = agentResult.status
            current.finishedAt = new Date().toISOString()
            await checkpoint(current, agentResult)
            return agentResult
          }
          result = {
            text: await ports.answer(
              identity.sessionId,
              agentResult.conversationRunId
            ),
          }
        } else
          result = await openTarget(
            d.ref.operation,
            args,
            signal,
            item.seal.environment
          )
        validatePluginValue(d.output, result)
        bytes += Buffer.byteLength(JSON.stringify(result))
        if (bytes > 16 * 1024 * 1024)
          throw problem(
            "步骤已经执行，累计输出超过 16 MiB，请核对结果。",
            "task_uncertain"
          )
        outputs.set(step.id, result)
        current.status = "completed"
        current.finishedAt = new Date().toISOString()
        await checkpoint(current, agent ? agentResult : {})
        sent = false
        current = undefined
      }
      return { status: "completed" }
    } catch (error) {
      const knownFailure = [
        "task_target",
        "task_rejected",
        "task_script_exit",
        "task_not_started",
      ].includes(error.issue?.code)
      const status =
        sent && !knownFailure
          ? "unknown"
          : signal.aborted
            ? "cancelled"
            : "failed"
      if (current) {
        current.status = status
        current.finishedAt = new Date().toISOString()
        await checkpoint(current, {}).catch(() => {})
      }
      return {
        status,
        issue:
          status === "unknown"
            ? operationError(
                "result_unknown",
                error.issue?.code === "task_uncertain"
                  ? error.issue.summary
                  : signal.aborted
                    ? "已请求停止，无法确认已执行的操作是否生效，请核对后再运行。"
                    : "操作已发出，请核对实际结果后再运行。",
                "check"
              ).issue
            : (error.issue ??
              problem(
                signal.aborted
                  ? "已停止运行。"
                  : "无法准备动作，请检查插件或目标文件。"
              ).issue),
      }
    } finally {
      await Promise.allSettled(releases.map(async (release) => release()))
      for (const resource of resources) this.locks.delete(resource)
    }
  }
}

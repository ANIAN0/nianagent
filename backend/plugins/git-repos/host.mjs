import { randomUUID } from "node:crypto"
import { compareUpstream } from "./upstream.mjs"
import { redactSensitive } from "../../redact.mjs"
import { detectGhCli, resolveCloneTarget, runClone } from "./clone.mjs"
import { gitReposOperations } from "./contract.mjs"
import { clampDepth, DEFAULT_SCAN_DEPTH, pathKey } from "./scanner.mjs"
import { createRepoStore } from "./store.mjs"

const MAX_TEXT_CHARS = 128 * 1024

const object = (properties = {}, required = []) => ({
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
  ...(maximum !== undefined ? { maximum } : {}),
})

const bool = (description) => ({ type: "boolean", description })

export const READ_ONLY_TOOLS = new Set([
  "list_repos",
  "list_tags",
  "get_repo",
  "list_roots",
])

function formatToolResult(payload) {
  const raw = JSON.stringify(payload, null, 2)
  const sanitized = redactSensitive(raw)
  const truncated = sanitized.length > MAX_TEXT_CHARS
  const text = truncated
    ? `${sanitized.slice(0, MAX_TEXT_CHARS)}\n\n[结果超过 128 KiB 已截断，请缩小过滤条件或 limit]`
    : sanitized
  return {
    content: [{ type: "text", text }],
    ...(truncated
      ? {}
      : {
          structuredContent:
            payload && typeof payload === "object" && !Array.isArray(payload)
              ? payload
              : { value: payload },
        }),
  }
}

function formatToolError(error) {
  const message = redactSensitive(
    error instanceof Error
      ? error.message
      : String(error || "本地 Git 仓库操作失败。")
  )
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  }
}

function toCompactRepo(repo) {
  return {
    id: repo.id,
    name: repo.name,
    path: repo.path,
    ownerRepo: repo.ownerRepo,
    remoteUrl: repo.remoteUrl,
    branch: repo.branch,
    tags: repo.tags,
    note: repo.note,
    available: repo.available,
  }
}

export async function activate(host) {
  const config = {
    defaultScanDepth: clampDepth(
      host.configuration?.defaultScanDepth,
      DEFAULT_SCAN_DEPTH
    ),
    readOnly: Boolean(host.configuration?.readOnly),
  }

  const store = createRepoStore(host.directory)
  let closed = false
  let frozen = false
  const lifecycle = new AbortController()
  let cachedSummary = {
    rootCount: 0,
    repoCount: 0,
    tagCount: 0,
  }

  const ensureAvailable = () => {
    if (closed) throw new Error("本地 Git 仓库插件已停用。")
    if (frozen)
      throw new Error("Moon 正在维护，本地 Git 仓库插件暂不接受新请求。")
  }

  const refreshCachedSummary = async (signal) => {
    try {
      const snapshot = await store.readSnapshot(signal)
      cachedSummary = {
        rootCount: snapshot.roots.length,
        repoCount: snapshot.repos.filter((repo) => repo.available).length,
        tagCount: snapshot.tags.length,
      }
    } catch {
      /* Keep last known summary. */
    }
  }

  await refreshCachedSummary(lifecycle.signal)

  const notifyChanged = async (reason, signal) => {
    await refreshCachedSummary(signal)
    host.emit?.("catalog-changed", { reason })
  }

  const cloneOnce = async (
    { repo, parentDir, folderName = "", tags = [], note = "" },
    signal
  ) => {
    const target = await resolveCloneTarget({ repo, parentDir, folderName })
    if (target.exists) {
      const snapshot = await store.readSnapshot(signal)
      const targetKey = pathKey(target.targetPath)
      const existing =
        snapshot.repos.find((item) => pathKey(item.path) === targetKey) || null
      return {
        outcome: "exists",
        repoSpec: target.repo,
        targetPath: target.targetPath,
        isGitRepo: target.isGitRepo,
        alreadyIndexed: Boolean(existing),
        repo: existing,
        message: existing
          ? "目标目录已存在且已在仓库列表中，已保留原有内容。"
          : target.isGitRepo
            ? "目标目录已存在且本身是 Git 仓库，已保留原有内容；可直接将该目录登记到列表。"
            : "目标目录已存在且不是 Git 仓库，已保留原有内容；请更换目录名或存放位置。",
      }
    }

    await runClone(target.repo, target.targetPath, signal)

    try {
      const res = await store.addRepo(
        { path: target.targetPath, tags, note },
        signal
      )
      await notifyChanged("repo-cloned", signal)
      return {
        outcome: "cloned",
        repoSpec: target.repo,
        targetPath: res.repo.path,
        isGitRepo: true,
        alreadyIndexed: !res.created,
        repo: res.repo,
        message: "仓库已克隆并自动登记到列表。",
      }
    } catch (error) {
      const detail = redactSensitive(
        error instanceof Error ? error.message : String(error)
      )
      return {
        outcome: "cloned_but_register_failed",
        repoSpec: target.repo,
        targetPath: target.targetPath,
        isGitRepo: true,
        alreadyIndexed: false,
        repo: null,
        message: `仓库已克隆到本地，但登记失败（${detail}）。可直接补登记该路径，无需重新下载。`,
      }
    }
  }

  const tasks = new Map()
  const cloningPaths = new Set()
  const executeCloneRepo = async (input, signal) => {
    const target = await resolveCloneTarget(input)
    const key = pathKey(target.targetPath)
    if (cloningPaths.has(key)) throw new Error("该目录正在克隆。")
    cloningPaths.add(key)
    try {
      return await cloneOnce(input, signal)
    } finally {
      cloningPaths.delete(key)
    }
  }

  function startTask(kind, path, repoId, input, action, announce = true) {
    ensureAvailable()
    const key = pathKey(path)
    if (tasks.get(key)?.view.running)
      throw new Error("该仓库已有任务正在运行。")
    const oldClones = Array.from(tasks).filter(
      ([, entry]) =>
        entry.view.kind === "clone" && !entry.view.running && !entry.view.repoId
    )
    for (const [oldKey] of oldClones.slice(0, -24)) tasks.delete(oldKey)
    const controller = new AbortController()
    const signal = AbortSignal.any([lifecycle.signal, controller.signal])
    const view = {
      id: randomUUID(),
      kind,
      path,
      repoId,
      running: true,
      message: { clone: "正在克隆", check: "正在检查上游", pull: "正在拉取" }[
        kind
      ],
      branch: "",
      upstream: "",
      ahead: 0,
      behind: 0,
      canPull: false,
      checkedAt: "",
      recover: false,
      tags: input.tags || [],
      note: input.note || "",
    }
    const entry = { view, controller, promise: null }
    tasks.set(key, entry)
    entry.promise = Promise.resolve()
      .then(() => action(signal))
      .then((result) => {
        Object.assign(view, result)
      })
      .catch((error) => {
        view.message = signal.aborted
          ? "任务已取消"
          : redactSensitive(error.message)
      })
      .finally(() => {
        view.running = false
        host.emit?.("catalog-changed", { reason: "task-ended" })
      })
    if (announce) host.emit?.("catalog-changed", { reason: "task-started" })
    return { ...view }
  }

  async function startSync(kind, input, signal) {
    const repo = await store.getRepo({ id: input.id }, signal)
    if (!repo.available) throw new Error("本地仓库不可用。")
    const previous = tasks.get(pathKey(repo.path))?.view
    if (
      kind === "pull" &&
      (!previous?.canPull ||
        previous.id !== input.checkId ||
        previous.repoId !== repo.id)
    ) {
      throw new Error("请先检查当前仓库的上游状态。")
    }
    return startTask(kind, repo.path, repo.id, {}, (taskSignal) =>
      compareUpstream(repo, kind === "pull" ? previous : null, taskSignal)
    )
  }

  const toolSpecs = [
    {
      name: "list_repos",
      description:
        "列出本机已索引的 Git 仓库及其绝对路径、GitHub owner/repo、当前分支、标签与备注。支持按标签（tag/tags）或关键词（query）过滤，便于直接获取本地参考代码的目录路径。",
      inputSchema: object({
        tag: str("按单个标签精确过滤（不区分大小写）"),
        tags: {
          type: "array",
          description: "按多个标签过滤（不区分大小写）",
          items: str("标签名"),
          maxItems: 16,
        },
        matchMode: str(
          "多标签匹配方式：all（同时包含，默认）或 any（包含任一）",
          {
            enum: ["all", "any"],
          }
        ),
        query: str(
          "关键词模糊过滤（匹配仓库名、owner/repo、路径、标签或备注）"
        ),
        includeUnavailable: bool("是否包含本地已失联的仓库，默认 false"),
        limit: int("最多返回条数（1-200，默认 50）", 1, 200),
      }),
      run: async (input, _ctx, signal) => {
        const result = await store.listRepos(input, signal)
        return {
          total: result.total,
          truncated: result.truncated,
          repos: result.repos.map(toCompactRepo),
          availableTags: result.availableTags,
        }
      },
    },
    {
      name: "list_tags",
      description:
        "列出所有本地 Git 仓库已使用的标签及其对应仓库数量，帮助先了解有哪些分类标签。",
      inputSchema: object({
        includeUnavailable: bool("是否计入已失联仓库的标签，默认 false"),
      }),
      run: async (input, _ctx, signal) => store.listTags(input, signal),
    },
    {
      name: "get_repo",
      description:
        "按 id、name、ownerRepo（如 owner/repo）或绝对路径获取单个本地 Git 仓库的完整详情与实时可用状态。",
      inputSchema: object({
        id: str("仓库唯一标识 ID"),
        name: str("仓库目录名称"),
        ownerRepo: str("GitHub owner/repo 名称"),
        path: str("仓库本机绝对路径"),
      }),
      run: async (input, _ctx, signal) => {
        if (!input.id && !input.name && !input.ownerRepo && !input.path) {
          throw new Error("请至少提供 id、name、ownerRepo 或 path 之一。")
        }
        const repo = await store.getRepo(input, signal)
        return toCompactRepo(repo)
      },
    },
    {
      name: "list_roots",
      description: "列出已配置的本地 Git 仓库扫描根目录及其已发现仓库数量。",
      inputSchema: object(),
      run: async (_input, _ctx, signal) => {
        const snapshot = await store.readSnapshot(signal)
        return {
          roots: snapshot.roots,
          totalRepos: snapshot.repos.filter((repo) => repo.available).length,
          lastScannedAt: snapshot.lastScannedAt,
        }
      },
    },
    {
      name: "scan_repos",
      description:
        "重新扫描全部或指定根目录下的本地 Git 仓库，增量更新路径、分支与远程信息，保留已有标签和备注。",
      inputSchema: object({
        rootId: str("可选：仅扫描指定根目录 ID"),
        rootPath: str("可选：仅扫描指定已配置的根目录路径"),
      }),
      run: async (input, _ctx, signal) => {
        const res = await store.scan(input, signal)
        await notifyChanged("scan", signal)
        return res
      },
    },
    {
      name: "set_repo_tags",
      description:
        "为指定的本地 Git 仓库设置、追加或移除标签，并可选更新备注说明。",
      inputSchema: object({
        id: str("仓库 ID"),
        name: str("仓库目录名称"),
        ownerRepo: str("GitHub owner/repo 名称"),
        path: str("仓库本机绝对路径"),
        tags: {
          type: "array",
          description: "标签列表",
          items: str("标签名"),
          maxItems: 32,
        },
        mode: str(
          "标签更新模式：replace（替换全部，默认）、add（追加）、remove（移除）",
          { enum: ["replace", "add", "remove"] }
        ),
        note: str("可选：更新仓库备注说明", { maxLength: 500 }),
      }),
      run: async (input, _ctx, signal) => {
        if (!input.id && !input.name && !input.ownerRepo && !input.path) {
          throw new Error(
            "请至少提供 id、name、ownerRepo 或 path 之一以定位仓库。"
          )
        }
        if (input.tags === undefined && input.note === undefined) {
          throw new Error("请至少提供 tags 或 note 之一。")
        }
        const res = await store.updateRepo(
          {
            id: input.id,
            name: input.name,
            ownerRepo: input.ownerRepo,
            path: input.path,
            tags: input.tags,
            tagMode: input.mode || "replace",
            note: input.note,
          },
          signal
        )
        await notifyChanged("repo-updated", signal)
        return { repo: toCompactRepo(res.repo) }
      },
    },
    {
      name: "add_root",
      description: "添加一个新的本地扫描根目录并立即扫描其中的 Git 仓库。",
      inputSchema: object(
        {
          path: str("本机根目录绝对路径", { minLength: 1 }),
          maxDepth: int("最大向下扫描深度（1-6）", 1, 6),
        },
        ["path"]
      ),
      run: async (input, _ctx, signal) => {
        const res = await store.addRoot(
          {
            path: input.path,
            maxDepth: input.maxDepth ?? config.defaultScanDepth,
            scanNow: true,
          },
          signal
        )
        await notifyChanged("root-added", signal)
        return res
      },
    },
    {
      name: "add_repo",
      description: "手动登记单个本地 Git 仓库，并可选附加初始标签和备注。",
      inputSchema: object(
        {
          path: str("Git 仓库本机绝对路径", { minLength: 1 }),
          tags: {
            type: "array",
            description: "初始标签列表",
            items: str("标签名"),
            maxItems: 32,
          },
          note: str("备注说明", { maxLength: 500 }),
        },
        ["path"]
      ),
      run: async (input, _ctx, signal) => {
        const res = await store.addRepo(input, signal)
        await notifyChanged("repo-added", signal)
        return { repo: toCompactRepo(res.repo), created: res.created }
      },
    },
    {
      name: "clone_repo",
      description:
        "委托本机 GitHub CLI（gh repo clone）将仓库克隆到指定本地父目录并自动登记到索引（不覆盖已存在目录）。",
      inputSchema: object(
        {
          repo: str(
            "GitHub 仓库（owner/repo、HTTPS 或 SSH 地址，原样传给 gh repo clone）",
            {
              minLength: 1,
            }
          ),
          parentDir: str("本地存放父目录绝对路径", { minLength: 1 }),
          folderName: str("可选：自定义目标文件夹名"),
          tags: {
            type: "array",
            description: "初始标签列表",
            items: str("标签名"),
            maxItems: 32,
          },
          note: str("备注说明", { maxLength: 500 }),
        },
        ["repo", "parentDir"]
      ),
      openWorld: true,
      run: async (input, _ctx, signal) => {
        const res = await executeCloneRepo(input, signal)
        return {
          ...res,
          repo: res.repo ? toCompactRepo(res.repo) : null,
        }
      },
    },
  ]

  const sharedTools = toolSpecs.map((spec) => {
    const readOnly = READ_ONLY_TOOLS.has(spec.name)
    return {
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      shareable: true,
      annotations: {
        readOnlyHint: readOnly,
        destructiveHint: false,
        idempotentHint: readOnly || spec.name === "scan_repos",
        openWorldHint: Boolean(spec.openWorld),
      },
      summarize: ({ phase, input, result }) => {
        if (phase === "input") {
          const keys =
            input && typeof input === "object" ? Object.keys(input) : []
          return `${spec.name}(${keys.join(",")})`
        }
        return result?.isError ? `${spec.name}:error` : `${spec.name}:ok`
      },
      execute: async (input, ctx, signal) => {
        try {
          ensureAvailable()
          if (!readOnly && config.readOnly) {
            throw new Error(
              "本地 Git 仓库插件当前处于只读模式，已拒绝写入操作。"
            )
          }
          const combined = signal
            ? AbortSignal.any([lifecycle.signal, signal])
            : lifecycle.signal
          combined.throwIfAborted()
          const payload = await spec.run(input || {}, ctx || {}, combined)
          return formatToolResult(payload)
        } catch (error) {
          return formatToolError(error)
        }
      },
    }
  })

  let cliProbe
  const buildStatus = async (signal) => {
    const [snapshot, gh] = await Promise.all([
      store.readSnapshot(signal),
      (cliProbe ??= detectGhCli(lifecycle.signal).finally(() => {
        setTimeout(() => {
          cliProbe = undefined
        }, 30000).unref()
      })),
    ])
    cachedSummary = {
      rootCount: snapshot.roots.length,
      repoCount: snapshot.repos.filter((repo) => repo.available).length,
      tagCount: snapshot.tags.length,
    }
    return {
      defaultScanDepth: config.defaultScanDepth,
      readOnly: config.readOnly,
      tasks: Array.from(tasks.values(), (entry) => ({ ...entry.view })),
      ghAvailable: gh.available,
      ghAuthenticated: gh.authenticated,
      ghVersion: gh.version,
      lastScannedAt: snapshot.lastScannedAt,
      roots: snapshot.roots,
      repos: snapshot.repos,
      tags: snapshot.tags,
      tools: toolSpecs.map((spec) => {
        const readOnly = READ_ONLY_TOOLS.has(spec.name)
        return {
          name: spec.name,
          description: spec.description,
          effect: readOnly ? "read" : "write",
          destructive: false,
          enabled: readOnly || !config.readOnly,
        }
      }),
    }
  }

  const businessState = () => {
    const suffix = config.readOnly ? "（只读）" : ""
    if (cachedSummary.repoCount === 0 && cachedSummary.rootCount === 0) {
      return `尚未配置扫描目录${suffix}`
    }
    return `已索引 ${cachedSummary.repoCount} 个仓库 · ${cachedSummary.tagCount} 个标签${suffix}`
  }

  const operation = (name, action) => ({
    ...gitReposOperations[name],
    execute: async (input, _context, signal) => {
      ensureAvailable()
      const combined = signal
        ? AbortSignal.any([lifecycle.signal, signal])
        : lifecycle.signal
      return { value: await action(input || {}, combined) }
    },
  })

  return {
    sharedTools,
    operations: {
      status: operation("status", (_input, signal) => buildStatus(signal)),
      pickDirectory: operation("pickDirectory", async (_input, signal) => {
        if (typeof host.workspaces?.pickDirectory !== "function") {
          throw new Error("系统目录选择器需要 Moon 桌面宿主。")
        }
        const path = await host.workspaces.pickDirectory(signal)
        return { path: typeof path === "string" ? path : null }
      }),
      addRoot: operation("addRoot", async (input, signal) => {
        const res = await store.addRoot(
          {
            path: input.path,
            maxDepth: input.maxDepth ?? config.defaultScanDepth,
            scanNow: input.scanNow !== false,
          },
          signal
        )
        await notifyChanged("root-added", signal)
        return res
      }),
      removeRoot: operation("removeRoot", async (input, signal) => {
        const res = await store.removeRoot(
          { id: input.id, removeRepos: Boolean(input.removeRepos) },
          signal
        )
        await notifyChanged("root-removed", signal)
        return res
      }),
      scan: operation("scan", async (input, signal) => {
        const res = await store.scan({ rootId: input.rootId || "" }, signal)
        await notifyChanged("scan", signal)
        return res
      }),
      addRepo: operation("addRepo", async (input, signal) => {
        const res = await store.addRepo(input, signal)
        const entry = tasks.get(pathKey(res.repo.path))
        if (entry?.view.recover)
          Object.assign(entry.view, {
            recover: false,
            repoId: res.repo.id,
            message: "已登记",
          })
        await notifyChanged("repo-added", signal)
        return res
      }),
      removeRepo: operation("removeRepo", async (input, signal) => {
        const res = await store.removeRepo({ id: input.id }, signal)
        const key = pathKey(res.removed.path)
        const task = tasks.get(key)
        if (task?.view.repoId === input.id) {
          task.controller.abort()
          tasks.delete(key)
        }
        await notifyChanged("repo-removed", signal)
        return res
      }),
      updateRepo: operation("updateRepo", async (input, signal) => {
        const res = await store.updateRepo(
          {
            id: input.id,
            tags: input.tags,
            tagMode: "replace",
            note: input.note,
          },
          signal
        )
        await notifyChanged("repo-updated", signal)
        return res
      }),
      startClone: operation("startClone", async (input) => {
        const target = await resolveCloneTarget(input)
        return startTask(
          "clone",
          target.targetPath,
          "",
          input,
          async (signal) => {
            const result = await executeCloneRepo(input, signal)
            return {
              message: result.message,
              repoId: result.repo?.id || "",
              recover:
                result.isGitRepo && !result.repo && result.outcome !== "cloned",
            }
          }
        )
      }),
      checkAllUpdates: operation("checkAllUpdates", async (_input, signal) => {
        const snapshot = await store.readSnapshot(signal)
        let tail = Promise.resolve()
        let accepted = 0
        for (const repo of snapshot.repos) {
          const key = pathKey(repo.path)
          if (!repo.available || tasks.get(key)?.view.running) continue
          const previous = tail
          startTask(
            "check",
            repo.path,
            repo.id,
            {},
            async (taskSignal) => {
              await previous
              taskSignal.throwIfAborted()
              return compareUpstream(repo, null, taskSignal)
            },
            false
          )
          tail = tasks.get(key).promise
          accepted++
        }
        if (accepted)
          host.emit?.("catalog-changed", { reason: "checks-started" })
        return { accepted }
      }),
      checkUpdates: operation("checkUpdates", (input, signal) =>
        startSync("check", input, signal)
      ),
      pullUpdates: operation("pullUpdates", (input, signal) =>
        startSync("pull", input, signal)
      ),
      cancelTask: operation("cancelTask", ({ id }) => {
        const entry = Array.from(tasks.values()).find(
          (item) => item.view.id === id
        )
        if (entry?.view.running) entry.controller.abort()
        return { accepted: Boolean(entry?.view.running) }
      }),
      cloneRepo: operation("cloneRepo", (input, signal) =>
        executeCloneRepo(input, signal)
      ),
    },
    status: businessState,
    async quiesce() {
      frozen = true
      for (const entry of tasks.values()) {
        if (entry.view.running) entry.controller.abort()
      }
      await Promise.all(Array.from(tasks.values(), (entry) => entry.promise))
    },
    resume() {
      frozen = false
    },
    async close() {
      closed = true
      frozen = true
      lifecycle.abort()
      await Promise.all(Array.from(tasks.values(), (entry) => entry.promise))
    },
  }
}

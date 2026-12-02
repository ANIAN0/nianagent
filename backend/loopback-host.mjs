// @ts-check
// 内置插件本机回环托管的公共构件：子进程监管与 JSON 响应。
// Host/Origin 校验由各插件执行（MCP 使用官方 SDK 校验器），此处只沉淀双方重复的实现。
import { spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { access, readFile } from "node:fs/promises"
import {
  createPluginProcesses,
  portIsFree,
  killProcessTree as killTree,
} from "./plugin-processes.mjs"
import { createPluginScope } from "./plugin-scope.mjs"
import {
  acceptsWorkbenchData,
  createWorkbenchUpgradeStore,
  validateUpgradeIntent,
} from "./workbench-upgrade.mjs"
import { check } from "./plugin-primitives.mjs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { replaceJson } from "./atomic-file.mjs"
import { redactSensitive } from "./redact.mjs"
import {
  workbenchDirectories,
  workbenchSettingsFile,
  readWorkbenchSettings,
} from "./workbench-settings.mjs"
import {
  activeReleaseFile,
  readWorkbenchRelease,
  workbenchAppPath,
} from "./workbench-paths.mjs"

export const sendJson = (res, status, value) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  })
  res.end(JSON.stringify(value ?? {}))
}

const sharedDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(sharedDir, "..")
const workbenchAppDir = join(repoRoot, workbenchAppPath)
const workbenchReleasesPointer = join(
  workbenchAppDir,
  ".releases",
  "current.json"
)
const workbenchLegacyStandaloneEntry = join(
  workbenchAppDir,
  ".next",
  "standalone",
  workbenchAppPath,
  "server.js"
)

const exists = async (path) => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

const resolveStandaloneEntry = async () => {
  try {
    const pointer = JSON.parse(await readFile(workbenchReleasesPointer, "utf8"))
    if (typeof pointer?.entry === "string" && pointer.entry.trim()) {
      const candidate = resolve(workbenchAppDir, pointer.entry)
      if (await exists(candidate)) return candidate
    }
  } catch {
    /* 无 release 指针时回退到旧路径 */
  }
  if (await exists(workbenchLegacyStandaloneEntry)) {
    return workbenchLegacyStandaloneEntry
  }
  return null
}

const pause = (ms) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

export function createWorkbenchSupervisor(plugins, logs) {
  const dataDirs = workbenchDirectories(resolve(plugins))
  const settingsFile = workbenchSettingsFile(plugins)
  const label = "共享工作台"
  const packaged = process.env.MOON_DESKTOP_PACKAGED === "1"
  let pluginRelease = null
  let linkToken = ""
  let development = null
  let recovery = null
  let unverifiedData = false
  const upgrade = createWorkbenchUpgradeStore(plugins, dataDirs)
  const migrationScope = createPluginScope()
  const migrationProcesses = createPluginProcesses(
    "moon-workbench-migration",
    migrationScope.scope
  )
  const installedRelease = () =>
    pluginRelease ||
    (packaged ? readWorkbenchRelease(sharedDir, activeReleaseFile) : null)
  const requestHeaders = (candidate = development) => {
    const token = candidate?.token || linkToken
    return token ? { "x-moon-workbench-token": token } : {}
  }
  async function checkCompatibleData(release) {
    const actual = await upgrade.version()
    check(
      acceptsWorkbenchData(release, actual),
      `现有工作台数据版本为 ${actual}，所选构建不可安全写入。`
    )
    return actual
  }

  function pickRelease(release) {
    pluginRelease = release
    linkToken = release ? randomBytes(24).toString("base64url") : ""
    attempted = false
  }

  async function holdRecovery(intent, release, failure) {
    const actual = await upgrade.version().catch(() => null)
    const backup = await upgrade.complete(intent).catch(() => undefined)
    recovery = {
      transactionId: intent.id,
      targetBuildId: intent.buildId,
      phase: intent.phase,
      ...(actual !== null ? { actualVersion: actual } : {}),
      canRestore: Boolean(backup),
      readable:
        actual !== null && acceptsWorkbenchData(release, actual, "read"),
      reason: failure,
    }
    issue = failure
    category = "config_error"
  }

  async function runMigration(release, intent) {
    const result = await migrationProcesses.processes.exec({
      binary: process.execPath,
      args: [release.migration],
      cwd: dirname(release.entry),
      managed: true,
      timeoutMs: 300000,
      maxStdoutBytes: 1024 * 1024,
      env: {
        MOON_NOTES_DATA_DIR: dataDirs.notes,
        MOON_SKILLS_DATA_DIR: dataDirs.skills,
        MOON_SESSIONS_DATA_DIR: dataDirs.sessions,
        MOON_WORKBENCH_MIGRATION_FROM: String(intent.beforeVersion),
        MOON_WORKBENCH_MIGRATION_TO: String(intent.targetVersion),
      },
    })
    check(result.code === 0, "工作台迁移程序未成功退出。")
    check(
      (await upgrade.version()) === intent.targetVersion,
      "工作台实际版本与迁移目标不一致。"
    )
  }
  let settings
  let loading
  const loadSettings = async () => {
    if (!settings) {
      loading ??= readWorkbenchSettings(plugins)
        .then((value) => {
          settings = value
        })
        .finally(() => {
          loading = undefined
        })
      await loading
    }
  }

  let child = null
  let external = false
  let running = false
  let issue = ""
  let category = "none"
  function rememberIssue(error) {
    issue = error instanceof Error ? error.message : String(error)
    category = error?.category || "start_failed"
  }
  let closed = false
  let connecting
  let changing
  let releasing
  let closing
  const activeModules = new Set()
  const lifecycle = new AbortController()

  const event = async (statusText, error = "") => {
    try {
      await logs?.append?.({
        source: "workbench",
        status: statusText,
        error,
      })
    } catch {
      /* 日志失败不影响主流程 */
    }
  }

  const currentPort = () => development?.port ?? settings.port
  const baseUrl = () => `http://127.0.0.1:${currentPort()}`
  const browserUrl = (path) => {
    const url = new URL(path, baseUrl())
    const token = development?.token || linkToken
    if (token) url.searchParams.set("moonWorkbenchSession", token)
    return url
  }
  const resolvedBaseUrl = async () => {
    check(
      !changing && !recovery && !unverifiedData,
      "请等待共享工作台切换或恢复完成。"
    )
    await loadSettings()
    const port = currentPort()
    if (!(await probeHealth(port))) {
      throw new Error("当前数据实例的工作台未就绪，请在插件详情中检查服务。")
    }
    return `http://127.0.0.1:${port}`
  }

  const verifiedSessionUrl = async (path) => {
    check(
      !changing && !recovery && !unverifiedData,
      "请等待共享工作台切换或恢复完成。"
    )
    await loadSettings()
    const port = currentPort()
    const pid = await probeInstance(port)
    if (!pid) throw new Error("当前数据实例的工作台未就绪。")
    const url = browserUrl(path)
    url.searchParams.set("workbenchPid", String(pid))
    return url.href
  }

  const probeInstance = async (
    port,
    timeoutMs = 1500,
    candidate = development
  ) => {
    try {
      const release = candidate ? null : await installedRelease()
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
        headers: requestHeaders(candidate),
      })
      if (!response.ok) return false
      const body = await response.json().catch(() => null)
      const matches =
        body?.ok === true &&
        body.app === "moon-workbench" &&
        (!candidate ||
          (body.protocol === 1 && body.developmentId === candidate.identity)) &&
        (!release || body.buildId === release.buildId) &&
        (!pluginRelease || body.protocol === pluginRelease.protocol) &&
        (![...activeModules].some((token) => token.description === "skills") ||
          (body.skillManagementVersion === 1 &&
            typeof body.projectDataRoot === "string" &&
            relative(body.projectDataRoot, resolve(plugins, "..")) === "")) &&
        body.port === port &&
        Object.entries(dataDirs).every(([kind, directory]) => {
          const actual = body.dataDirs?.[kind]
          return (
            typeof actual === "string" &&
            isAbsolute(actual) &&
            relative(actual, directory) === ""
          )
        })
      return matches && Number.isSafeInteger(body.pid) && body.pid > 0
        ? body.pid
        : null
    } catch {
      return null
    }
  }

  const probeHealth = async (port = currentPort(), timeoutMs = 1500) =>
    Boolean(await probeInstance(port, timeoutMs))

  const startChild = async (port) => {
    // 默认走版本化 standalone 产物（支持运行中构建新版后「重启服务」无缝切换，无 Windows EBUSY 锁）；
    // 设置 MOON_WORKBENCH_DEV=1 可使用 Next 开发服务。
    const devEnv = (process.env.MOON_WORKBENCH_DEV || "").trim()
    const release = await installedRelease()
    const devMode =
      !packaged &&
      !pluginRelease &&
      devEnv
        .split(",")
        .some((value) =>
          ["1", "notes", "skills", "sessions"].includes(value.trim())
        )
    const packagedEntry =
      pluginRelease?.entry ??
      (release ? join(sharedDir, release.directory, "server.js") : null)
    if (packagedEntry && !(await exists(packagedEntry))) {
      throw Object.assign(new Error(`缺少随包工作台入口：${packagedEntry}`), {
        category: "config_error",
      })
    }
    const standaloneEntry =
      packagedEntry ?? (devMode ? null : await resolveStandaloneEntry())
    const sessionsEnabled = [...activeModules].some(
      (token) => token.description === "sessions"
    )
    const env = {
      ...process.env,
      MOON_WORKBENCH_BUILD_ID: release?.buildId,
      MOON_WORKBENCH_LINK_TOKEN: linkToken || undefined,
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      MOON_NOTES_DATA_DIR: dataDirs.notes,
      MOON_PROJECT_DATA_DIR: resolve(plugins, ".."),
      MOON_SKILLS_DATA_DIR: dataDirs.skills,
      MOON_SESSIONS_DATA_DIR: dataDirs.sessions,
      MOON_CONVERSATIONS_DIR: join(resolve(plugins, ".."), "conversations"),
      MOON_SESSIONS_MODULE_ENABLED: sessionsEnabled ? "1" : "0",
      MOON_WORKBENCH_PORT: String(port),
    }

    let proc
    if (
      pluginRelease &&
      process.platform === "win32" &&
      process.env.MOON_DESKTOP_EXECUTABLE
    ) {
      proc = spawn(
        process.env.MOON_DESKTOP_EXECUTABLE,
        [
          "--moon-managed-child",
          "--stdin-mode=null",
          "--",
          process.execPath,
          standaloneEntry,
        ],
        {
          cwd: dirname(standaloneEntry),
          env: { ...env, MOON_BACKEND_PID: String(process.pid) },
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }
      )
    } else if (!devMode && standaloneEntry) {
      proc = spawn(process.execPath, [standaloneEntry], {
        detached: process.platform !== "win32",
        cwd: dirname(standaloneEntry),
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
    } else {
      const nextBin = join(
        workbenchAppDir,
        "node_modules",
        "next",
        "dist",
        "bin",
        "next"
      )
      proc = spawn(
        process.execPath,
        [nextBin, "dev", "--hostname", "127.0.0.1", "--port", String(port)],
        {
          cwd: workbenchAppDir,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
          windowsHide: true,
        }
      )
    }

    const launch = { error: /** @type {NodeJS.ErrnoException | null} */ (null) }
    proc.once("error", (error) => {
      launch.error = error
    })
    let stderrTail = ""
    proc.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1200)
    })
    proc.stdout?.resume()
    proc.on("exit", (code) => {
      if (child === proc) {
        child = null
        running = false
        if (!closed && code !== 0 && code !== null) {
          category = "exited"
          issue = `独立工作台进程已退出（code=${code}）`
          void event("exited", issue)
        }
      }
    })

    // next dev 首次访问还需编译健康路由。
    const startupTimeoutMs = standaloneEntry ? 25_000 : 300_000
    const probeTimeoutMs = standaloneEntry ? 1000 : 5000
    const deadline = Date.now() + startupTimeoutMs
    while (!closed && Date.now() < deadline) {
      if (launch.error) {
        throw new Error(
          `无法启动独立工作台：${launch.error.code ?? launch.error.message}`
        )
      }
      if (proc.exitCode !== null) {
        throw new Error(
          `独立工作台启动失败（code=${proc.exitCode}）：${redactSensitive(
            stderrTail.trim() || "请检查端口或构建产物。"
          )}`
        )
      }
      const remainingMs = Math.max(1, deadline - Date.now())
      if (await probeHealth(port, Math.min(probeTimeoutMs, remainingMs))) {
        // Compile the development reader while the desktop plugin is showing its controls.
        // Readiness and the packaged server do not depend on this warm-up.
        if (!standaloneEntry && sessionsEnabled) {
          const origin = `http://127.0.0.1:${port}`
          const warmup = AbortSignal.any([
            lifecycle.signal,
            AbortSignal.timeout(90_000),
          ])
          for (const path of [
            "/sessions",
            "/api/sessions/library?open=first",
          ]) {
            void fetch(origin + path, { signal: warmup, redirect: "error" })
              .then((response) => response.body?.cancel())
              .catch(() => {})
          }
        }
        return proc
      }
      await pause(300)
    }
    await killTree(proc)
    throw Object.assign(
      new Error("独立工作台启动超时，未通过 /api/health 检查。"),
      { category: "startup_timeout" }
    )
  }

  const stopChild = async () => {
    const current = child
    await killTree(current)
    if (child === current) child = null
    external = false
    running = false
  }

  const canReuse = async (port) => {
    if (await probeHealth(port, 10_000)) return true
    if (!(await portIsFree(port)))
      throw Object.assign(
        new Error(
          `${label}端口 ${port} 已占用，已有服务与当前工作台不匹配，请先退出占用端口的服务。`
        ),
        { category: "port_in_use" }
      )
    return false
  }

  const connect = async (port) =>
    (await canReuse(port)) ? null : startChild(port)

  const adopt = (proc) => {
    child = proc
    external = proc === null
    running = true
    issue = ""
  }

  const restartChild = async () => {
    if (development) {
      if (!(await probeHealth()))
        throw new Error("关联的 Next 开发服务未通过探活，请在原启动处检查。")
      adopt(null)
      return
    }
    if (external && (await probeHealth())) {
      if (running) throw new Error("工作台由外部启动，请在原启动处重启。")
      adopt(null)
      return
    }
    await stopChild()
    try {
      adopt(await connect(settings.port))
    } catch (error) {
      rememberIssue(error)
      throw error
    }
  }

  // 注册插件只创建模块入口；第一次打开详情或调用工具时才连接。
  let attempted = false
  const ensureRunning = async () => {
    await loadSettings()
    await releasing
    if (closed || changing || recovery || unverifiedData) return false
    if (development) {
      external = true
      running = await probeHealth(development.port, 5000)
      issue = running ? "" : "关联的 Next 开发服务已断开。"
      return running
    }
    if (connecting) return connecting
    if (attempted) {
      const port = settings.port
      // A live developer server can take several seconds to answer while compiling or indexing.
      const healthy = await probeHealth(port, 10_000)
      if (closed || changing || settings.port !== port) return false
      if (healthy && !child && !external) adopt(null)
      running = healthy
      return healthy
    }
    attempted = true
    connecting = (async () => {
      try {
        adopt(await connect(settings.port))
        await event(external ? "connected" : "started")
        return !closed
      } catch (error) {
        rememberIssue(error)
        await event("start_failed", issue)
        return false
      }
    })().finally(() => {
      connecting = undefined
    })
    return connecting
  }

  const statusValue = (kind, healthy) => ({
    running: healthy,
    url: browserUrl(`/${kind}`).href,
    port: currentPort(),
    revision: settings.revision,
    issue:
      issue ||
      (external && !healthy ? "外部工作台连接已断开，请重新连接。" : ""),
    logIssue: logs?.issue || "",
  })

  const change = (action) => {
    if (changing || closed) {
      throw new Error(`${label}正在变更或停止。`)
    }
    changing = Promise.resolve()
      .then(async () => {
        await loadSettings()
        await releasing
        await connecting
        if (closed) throw new Error("共享工作台正在关闭。")
        return action()
      })
      .finally(() => {
        changing = undefined
      })
    return changing
  }

  function forModule(kind, operationsSpec) {
    let paused = false
    const moduleToken = Symbol(kind)
    activeModules.add(moduleToken)
    const operation = (name, action) => ({
      ...operationsSpec[name],
      async execute(input, _context, signal) {
        if (paused || closed) throw new Error("插件已暂停或停止。")
        return { value: await action(input, signal) }
      },
    })

    const baseOperations = {
      status: operation("status", async () =>
        statusValue(kind, await ensureRunning())
      ),
      reload: operation("reload", () =>
        change(async () => {
          attempted = true
          await restartChild()
          await event("restarted")
          return { version: Date.now() }
        })
      ),
      save: operation("save", (input, signal) =>
        change(async () => {
          signal = AbortSignal.any([
            lifecycle.signal,
            ...(signal ? [signal] : []),
          ])
          if (input.revision !== settings.revision) {
            throw new Error("配置已变化，请重新读取。")
          }
          if (development)
            throw new Error("请在开发服务的启动命令中修改端口，再重新关联。")
          signal?.throwIfAborted()
          if (!child && (await probeHealth())) {
            adopt(null)
            attempted = true
            throw new Error("工作台由外部启动，请在原启动处更改端口。")
          }
          const next = { port: input.port, revision: settings.revision + 1 }
          if (next.port === settings.port) {
            await replaceJson(settingsFile, next, { signal })
          } else {
            // 先查目标端口，停止旧进程后再启动。写配置失败则恢复旧监听。
            await canReuse(next.port)
            signal.throwIfAborted()
            const restore = Boolean(child)
            await stopChild()
            attempted = true
            try {
              adopt(await connect(next.port))
              await replaceJson(settingsFile, next, { signal })
            } catch (error) {
              await stopChild()
              rememberIssue(error)
              if (restore && !closed) await restartChild()
              throw error
            }
          }
          settings = next
          return statusValue(kind, running)
        })
      ),
    }

    return {
      isRunning: async () => !paused && (await ensureRunning()) && !paused,
      baseUrl,
      requestHeaders,
      resolvedBaseUrl,
      baseOperations,
      statusText: () =>
        issue || (running ? `共享工作台 ${settings.port}` : "按需连接"),
      quiesce() {
        paused = true
      },
      resume() {
        paused = false
      },
      async close() {
        paused = true
        if (!activeModules.delete(moduleToken)) return
        if (activeModules.size > 0 || closed) return
        // 所有工作台模块均已停用：回收 Moon 自启的子进程，不干涉外部进程。
        await changing?.catch(() => {})
        await connecting
        if (activeModules.size > 0 || closed) return
        attempted = false
        issue = ""
        if (!external && child) {
          releasing = stopChild().finally(() => {
            releasing = undefined
          })
          await releasing
          await event("stopped")
        } else if (external) {
          external = false
          running = false
        }
      },
    }
  }

  return {
    async connectDevelopment(candidate) {
      return change(async () => {
        if (!candidate && !development) return
        check(!recovery && !unverifiedData, "请先完成共享工作台迁移恢复。")
        if (
          candidate &&
          !(await probeInstance(candidate.port, 5000, candidate))
        )
          throw new Error("本机开发服务的身份、凭据、端口或数据目录不匹配。")
        if (child) await stopChild()
        development = candidate
        external = Boolean(candidate)
        running = Boolean(candidate)
        attempted = false
        issue = ""
      })
    },
    async selectRelease(
      release,
      { startup = false, journal = undefined } = {}
    ) {
      if (startup) {
        if (recovery || unverifiedData) return
        await checkCompatibleData(release)
        pickRelease(release)
        return
      }
      return change(async () => {
        check(!recovery && !unverifiedData, "请先完成共享工作台迁移恢复。")
        check(
          !development && !(external && running),
          "请先断开自启工作台再切换共享构建。"
        )
        const actual = await upgrade.version()
        const migrate =
          release &&
          actual !== null &&
          actual !== release.dataSchemaVersion &&
          !!release.migration
        check(
          migrate ? journal : acceptsWorkbenchData(release, actual),
          "目标构建不可安全写入现有数据，需要迁移程序。"
        )
        const previous = pluginRelease
        const previousToken = linkToken
        const restart = !!child
        let intent
        let wroteData = false
        const advance = async (phase) => {
          intent = { ...intent, phase }
          await journal.set(intent, intent.id)
        }
        try {
          if (migrate) {
            intent = {
              id: randomUUID(),
              buildId: release.buildId,
              beforeVersion: actual,
              targetVersion: release.dataSchemaVersion,
              phase: "backing-up",
            }
            await journal.set(intent)
          }
          if (restart) await stopChild()
          if (intent) {
            check(
              await portIsFree(settings.port),
              "共享工作台端口仍在使用，暂缓数据库迁移。"
            )
            await upgrade.backup(intent)
            await advance("ready")
            await advance("migrating")
            wroteData = true
            await runMigration(release, intent)
            await advance("validating")
          }
          pickRelease(release)
          if (intent || (restart && activeModules.size)) {
            adopt(await connect(settings.port))
            attempted = true
          }
          if (journal) await journal.commit()
        } catch (error) {
          await stopChild()
          pickRelease(previous)
          linkToken = previousToken
          if (wroteData) {
            await holdRecovery(
              intent,
              release,
              "迁移或候选探活未完成。请恢复备份，或核对后继续激活候选构建。"
            )
          } else {
            if (intent) await journal.set(undefined, intent.id).catch(() => {})
            if (restart) {
              try {
                await checkCompatibleData(previous)
                adopt(await connect(settings.port))
                attempted = true
              } catch (failure) {
                rememberIssue(failure)
              }
            }
          }
          throw error
        }
      })
    },
    async reconcileUpgrade(intent, release, journal, action = "startup") {
      return change(async () => {
        validateUpgradeIntent(intent)
        const reason =
          development || (external && running)
            ? "请先断开自启工作台再恢复数据。"
            : undefined
        if (!reason && child) await stopChild()
        const occupied =
          reason ||
          (!(await portIsFree(settings.port)) &&
            "共享工作台端口仍在使用，请先停止占用服务。")
        if (occupied) {
          await holdRecovery(intent, release, occupied)
          if (action !== "startup") throw new Error(occupied)
          return "blocked"
        }
        unverifiedData = false
        if (action === "restore" || intent.phase === "restoring") {
          check(await upgrade.complete(intent), "工作台备份未完成，无法恢复。")
          intent = { ...intent, phase: "restoring" }
          await journal.set(intent, intent.id)
          try {
            await upgrade.restore(intent)
            await journal.set(undefined, intent.id)
            recovery = null
            issue = ""
            return "previous"
          } catch (error) {
            await holdRecovery(
              intent,
              release,
              "恢复尚未完成。修复数据目录后可继续恢复。"
            )
            if (action !== "startup") throw error
            return "blocked"
          }
        }
        let actual
        try {
          actual = await upgrade.version()
        } catch (error) {
          await holdRecovery(
            intent,
            release,
            "无法读取当前数据库版本，请从迁移前备份恢复。"
          )
          if (action !== "startup") throw error
          return "blocked"
        }
        if (
          ["backing-up", "ready"].includes(intent.phase) &&
          actual === intent.beforeVersion &&
          action === "startup"
        ) {
          await journal.set(undefined, intent.id)
          return "previous"
        }
        if (
          release &&
          actual === intent.targetVersion &&
          acceptsWorkbenchData(release, actual)
        ) {
          pickRelease(release)
          try {
            adopt(await connect(settings.port))
            attempted = true
            await journal.commit()
            recovery = null
            issue = ""
            return "target"
          } catch (error) {
            await stopChild()
            await holdRecovery(
              intent,
              release,
              "候选构建未通过探活，迁移备份仍可恢复。"
            )
            if (action !== "startup") throw error
            return "blocked"
          }
        }
        await holdRecovery(
          intent,
          release,
          "实际数据版本无法确认可写，请恢复完成的迁移前备份。"
        )
        if (action !== "startup") throw new Error(recovery.reason)
        return "blocked"
      })
    },
    recoveryStatus: () => recovery,
    blockUnverifiedData() {
      unverifiedData = true
      issue = "工作台迁移记录无法安全读取。保留现有数据，等待恢复。"
      category = "config_error"
    },
    forModule,
    resolvedBaseUrl,
    verifiedSessionUrl,
    runtimeSnapshot() {
      if (!activeModules.size && !running && !issue && !recovery) return []
      const errorCategory = issue
        ? category
        : external && !running
          ? "disconnected"
          : "none"
      const labels = {
        none: running ? "运行中" : "已停止",
        port_in_use: "端口被占用",
        startup_timeout: "启动超时",
        exited: "进程已退出",
        start_failed: "启动失败",
        disconnected: "外部连接已断开",
        config_error: "工作台配置错误",
      }
      return [
        {
          name: label,
          running,
          external,
          ...(settings && { port: currentPort() }),
          ...(child?.pid && { pid: child.pid }),
          activeModules: [
            ...new Set([...activeModules].map((token) => token.description)),
          ],
          errorCategory,
          statusLabel: recovery ? "等待迁移恢复" : labels[errorCategory],
          ...(recovery ? { recovery } : {}),
          ...(development
            ? { developmentId: development.identity, protocol: 1 }
            : pluginRelease && {
                buildId: pluginRelease.buildId,
                protocol: pluginRelease.protocol,
              }),
        },
      ]
    },
    close() {
      if (closing) return closing
      closed = true
      lifecycle.abort()
      migrationScope.transition("closing")
      closing = (async () => {
        await migrationProcesses.stop(true)
        await changing?.catch(() => {})
        await connecting
        await releasing
        await stopChild()
        if (attempted) await event("stopped")
      })()
      return closing
    },
  }
}

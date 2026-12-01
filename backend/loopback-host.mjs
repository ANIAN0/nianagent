// @ts-check
// 内置插件本机回环托管的公共构件：子进程监管与 JSON 响应。
// Host/Origin 校验由各插件执行（MCP 使用官方 SDK 校验器），此处只沉淀双方重复的实现。
import { spawn } from "node:child_process"
import { access, readFile } from "node:fs/promises"
import { portIsFree, killProcessTree as killTree } from "./plugin-processes.mjs"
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
  const installedRelease = () =>
    readWorkbenchRelease(sharedDir, activeReleaseFile)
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

  const baseUrl = () => `http://127.0.0.1:${settings.port}`
  const resolvedBaseUrl = async () => {
    await loadSettings()
    const { port } = settings
    if (!(await probeHealth(port))) {
      throw new Error("当前数据实例的工作台未就绪，请在插件详情中检查服务。")
    }
    return `http://127.0.0.1:${port}`
  }

  const verifiedSessionUrl = async (path) => {
    await loadSettings()
    const { port } = settings
    const pid = await probeInstance(port)
    if (!pid) throw new Error("当前数据实例的工作台未就绪。")
    const url = new URL(`http://127.0.0.1:${port}${path}`)
    url.searchParams.set("workbenchPid", String(pid))
    return url.href
  }

  const probeInstance = async (port, timeoutMs = 1500) => {
    try {
      const release = packaged ? await installedRelease() : null
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      })
      if (!response.ok) return false
      const body = await response.json().catch(() => null)
      const matches =
        body?.ok === true &&
        body.app === "moon-workbench" &&
        (!release || body.buildId === release.buildId) &&
        (![...activeModules].some(token => token.description === "skills") ||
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

  const probeHealth = async (port = settings.port, timeoutMs = 1500) =>
    Boolean(await probeInstance(port, timeoutMs))

  const startChild = async (port) => {
    // 默认走版本化 standalone 产物（支持运行中构建新版后「重启服务」无缝切换，无 Windows EBUSY 锁）；
    // 设置 MOON_WORKBENCH_DEV=1 可使用 Next 开发服务。
    const devEnv = (process.env.MOON_WORKBENCH_DEV || "").trim()
    const release = packaged ? await installedRelease() : null
    const devMode =
      !packaged &&
      devEnv
        .split(",")
        .some((value) =>
          ["1", "notes", "skills", "sessions"].includes(value.trim())
        )
    const packagedEntry = release
      ? join(sharedDir, release.directory, "server.js")
      : null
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
    if (!devMode && standaloneEntry) {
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
    if (closed || changing) return false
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
    url: `${baseUrl()}/${kind}`,
    port: settings.port,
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
    forModule,
    resolvedBaseUrl,
    verifiedSessionUrl,
    runtimeSnapshot() {
      if (!activeModules.size && !running && !issue) return []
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
          ...(settings && { port: settings.port }),
          ...(child?.pid && { pid: child.pid }),
          activeModules: [
            ...new Set([...activeModules].map((token) => token.description)),
          ],
          errorCategory,
          statusLabel: labels[errorCategory],
        },
      ]
    },
    close() {
      if (closing) return closing
      closed = true
      lifecycle.abort()
      closing = (async () => {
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

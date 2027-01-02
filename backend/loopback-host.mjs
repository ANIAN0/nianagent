// @ts-check
// 内置插件本机回环托管的公共构件：子进程监管与 JSON 响应。
// Host/Origin 校验由各插件执行（MCP 使用官方 SDK 校验器），此处只沉淀双方重复的实现。
import { homedir } from "node:os"
import { stripVTControlCharacters } from "node:util"
import { spawn } from "node:child_process"
import { createHash, createHmac, randomBytes } from "node:crypto"
import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import { portIsFree, killProcessTree as killTree } from "./plugin-processes.mjs"
import {
  acceptsWorkbenchData,
  createWorkbenchUpgradeStore,
  existingWorkbenchData,
  validateUpgradeIntent,
} from "./workbench-upgrade.mjs"
import { check } from "./plugin-primitives.mjs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { replaceJson } from "./atomic-file.mjs"
import { redactSensitive } from "./redact.mjs"
import { operationError } from "./operation-issue.mjs"
import {
  workbenchSettingsFile,
  readWorkbenchSettings,
} from "./workbench-settings.mjs"
import { activeReleaseFile, readWorkbenchRelease } from "./workbench-paths.mjs"
import { startWorkbenchRpc } from "./workbench-rpc.mjs"

export const sendJson = (res, status, value) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  })
  res.end(JSON.stringify(value ?? {}))
}

const sharedDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(sharedDir, "..")
const exists = async (path) => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

const pause = (ms) =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

export function createWorkbenchSupervisor(
  plugins,
  logs,
  callPlugin,
  applications = () => []
) {
  const { dataDirs } = existingWorkbenchData(plugins)
  const settingsFile = workbenchSettingsFile(plugins)
  const invitations = join(plugins, "workbench-invitations")
  const label = "共享工作台"
  const packaged = process.env.MOON_DESKTOP_PACKAGED === "1"
  let pluginRelease = null
  let linkToken = ""
  let development = null
  let recovery = null
  let unverifiedData = false
  const upgrade = createWorkbenchUpgradeStore(plugins, dataDirs)
  const installedRelease = async () => {
    if (pluginRelease) return pluginRelease
    if (packaged) {
      return readWorkbenchRelease(sharedDir, activeReleaseFile).catch(
        (error) => {
          if (
            error.code === "ENOENT" &&
            error.path === join(sharedDir, activeReleaseFile)
          )
            return null
          throw error
        }
      )
    }
    const { workbench } = JSON.parse(
      await readFile(
        join(repoRoot, ".dev/official-runtime/current.json"),
        "utf8"
      )
    )
    if (workbench === "") return null
    const metadata = JSON.parse(
      await readFile(join(workbench, "package.json"), "utf8")
    )
    return { buildId: metadata.moon.buildId, directory: join(workbench, "app") }
  }
  const requestHeaders = (candidate = development) => {
    const token = candidate?.token || linkToken
    return token ? { "x-moon-workbench-token": token } : {}
  }
  const runtimeFile = join(invitations, `runtime-${process.pid}.json`)
  const directories = () =>
    Object.fromEntries(
      applications().map(({ module, directory }) => [module, directory])
    )
  const effectiveDirs = () => {
    const current = directories()
    return Object.fromEntries(
      Object.entries(dataDirs).map(([key, fallback]) => [
        key,
        current[key] || fallback,
      ])
    )
  }
  let guard = ""
  let publishing = Promise.resolve()
  function publishRuntime() {
    const snapshot = { directories: { ...dataDirs, ...directories() }, guard }
    publishing = publishing
      .catch(() => {})
      .then(() => replaceJson(runtimeFile, snapshot))
    return publishing
  }

  async function checkCompatibleData(release, target = undefined) {
    const actual = await createWorkbenchUpgradeStore(
      plugins,
      effectiveDirs()
    ).version(target)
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

  let startedAt
  let child = null
  let childRpc = null
  let developmentRpc = null

  let managedDev = null

  async function stopDevelopment(service) {
    await killTree(service.proc)
    await unlink(service.key).catch(() => {})
  }

  async function launchDevelopment(repository, port) {
    check(await portIsFree(port), "开发端口已占用，请连接已有服务或释放端口。")
    const cwd = join(repository, "apps", "workbench")
    const identity = `workbench-dev-${randomBytes(16).toString("hex")}`
    const key = join(homedir(), ".moon", "workbench-dev", identity + ".key")
    const launcher =
      process.platform === "win32" && process.env.MOON_DESKTOP_EXECUTABLE
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(?:MOON_|NODE_OPTIONS$)/i.test(name)
      )
    )
    const args = [join(cwd, "dev.mjs")]
    const proc = spawn(
      launcher || process.execPath,
      launcher
        ? [
            "--moon-managed-child",
            "--stdin-mode=null",
            "--",
            process.execPath,
            ...args,
          ]
        : args,
      {
        cwd,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["pipe", "ignore", "pipe"],
        env: {
          ...env,
          NODE_ENV: "development",
          PORT: String(port),
          MOON_DESKTOP_PID: process.env.MOON_DESKTOP_PID,
          MOON_BACKEND_PID: String(process.pid),
          MOON_MANAGED_DEV_ID: identity,
          MOON_DATA_DIR: resolve(plugins, ".."),
        },
      }
    )
    let failure = ""
    let stderr = ""
    proc.stderr?.setEncoding("utf8").on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-4096)
    })
    proc.once("error", (error) => {
      failure = error.message
    })
    const service = { proc, key, identity, repository }
    try {
      const until = Date.now() + 90000
      while (!closed && Date.now() < until) {
        check(
          !failure && proc.exitCode === null && !proc.signalCode,
          "开发服务启动失败，请检查仓库依赖和 Next.js 开发锁。"
        )
        if (!(await portIsFree(port)) && (await exists(key))) return service
        await pause(200)
      }
      throw new Error("开发工作台启动超时，请检查依赖和 dev.mjs 版本。")
    } catch (error) {
      await stopDevelopment(service)
      const detail = redactSensitive(
        stripVTControlCharacters(failure || stderr)
      ).trim()
      if (detail)
        throw operationError(
          "workbench_development_failed",
          error.message.startsWith("开发")
            ? error.message
            : "开发工作台启动失败。",
          "retry",
          detail.slice(-1500)
        )
      throw error
    }
  }

  async function detachDevelopmentRpc() {
    if (managedDev) {
      await stopDevelopment(managedDev)
      managedDev = null
    }
    if (!developmentRpc) return
    const { file, rpc } = developmentRpc
    developmentRpc = null
    rpc.close()
    await unlink(file).catch(() => {})
  }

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
  let activatingGroup = false
  let releasing
  let closing
  const activeModules = new Set()
  const moduleNames = () =>
    new Set([
      ...applications()
        .filter((app) => app.enabled)
        .map((app) => app.module),
      ...[...activeModules].map((token) => token.description),
    ])
  const observers = new Set()
  const notifyAvailability = () => {
    for (const listener of observers) {
      try {
        listener()
      } catch {
        /* disconnected desktop */
      }
    }
  }
  const lifecycle = new AbortController()

  const event = async (statusText, error = "") => {
    notifyAvailability()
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
  const invitationUrl = async (path) => {
    const url = new URL(path, baseUrl())
    const token = development?.token || linkToken
    check(url.origin === baseUrl() && token, "工作台实例未启用本机浏览器鉴权。")
    const invitation = randomBytes(24).toString("base64url")
    const file = join(invitations, invitation)
    const ttl = 120_000
    await mkdir(invitations, { recursive: true, mode: 0o700 })
    await writeFile(
      file,
      JSON.stringify({
        path: url.pathname,
        expires: Date.now() + ttl,
        instance: createHash("sha256").update(token).digest("hex"),
      }),
      { flag: "wx", mode: 0o600 }
    )
    setTimeout(() => void unlink(file).catch(() => {}), ttl).unref()
    url.searchParams.set("moonWorkbenchSession", invitation)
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
    const url = await invitationUrl(path)
    url.searchParams.set("workbenchPid", String(pid))
    return url.href
  }

  // Never send a credential to a user-supplied port during discovery or rechecks.
  async function developmentHealth(port, timeoutMs, current) {
    const challenge = randomBytes(24).toString("hex")
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      headers: { "x-moon-workbench-challenge": challenge },
    })
    const body = response.ok && (await response.json())
    const identity = body?.developmentId
    check(
      body?.app === "moon-workbench" &&
        body.protocol === 1 &&
        typeof identity === "string" &&
        /^workbench-dev-[a-f0-9]{32}$/.test(identity),
      "该地址不是工作台开发服务，请使用最新启动命令。"
    )
    const token =
      current?.token ??
      (await readFile(
        join(homedir(), ".moon", "workbench-dev", `${identity}.key`),
        "utf8"
      ))
    const proof = createHmac("sha256", token)
      .update(`health:${challenge}:${identity}:${port}:${body.pid}`)
      .digest("base64url")
    check(body.proof === proof, "工作台实例已变化，请重新连接。")
    return { body, candidate: { port, identity, token } }
  }

  function matchingProcess(body, port, candidate, release) {
    const unlinked = candidate && candidate.token !== development?.token
    const matches =
      body?.ok === true &&
      body.app === "moon-workbench" &&
      (!candidate ||
        (body.protocol === 1 && body.developmentId === candidate.identity)) &&
      (!release || body.buildId === release.buildId) &&
      [...moduleNames()].every((name) => body.modules?.includes(name)) &&
      (!pluginRelease || body.protocol === pluginRelease.protocol) &&
      ((!candidate && !body.projectDataRoot) ||
        (body.skillManagementVersion === 1 &&
          typeof body.projectDataRoot === "string" &&
          relative(body.projectDataRoot, resolve(plugins, "..")) === "")) &&
      body.port === port &&
      Object.entries(effectiveDirs()).every(([kind, directory]) => {
        const actual = body.dataDirs?.[kind]
        return (
          typeof actual === "string" &&
          isAbsolute(actual) &&
          (relative(actual, directory) === "" ||
            (unlinked && relative(actual, dataDirs[kind]) === ""))
        )
      })
    return matches && Number.isSafeInteger(body.pid) && body.pid > 0
      ? body.pid
      : null
  }

  const probeInstance = async (
    port,
    timeoutMs = 1500,
    candidate = development
  ) => {
    try {
      const release = candidate ? null : await installedRelease()
      if (!candidate && !release) return false
      let body
      if (candidate) {
        body = (await developmentHealth(port, timeoutMs, candidate)).body
      } else {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
          headers: requestHeaders(candidate),
        })
        if (!response.ok) return false
        body = await response.json()
      }
      return matchingProcess(body, port, candidate, release)
    } catch {
      return null
    }
  }

  const probeHealth = async (port = currentPort(), timeoutMs = 1500) =>
    Boolean(await probeInstance(port, timeoutMs))

  const startChild = async (port) => {
    const release = await installedRelease()
    if (!release)
      throw Object.assign(
        new Error(
          "尚未安装共享工作台服务。请在插件详情安装正式服务，或连接本地工作台服务。"
        ),
        { category: "config_error" }
      )
    await checkCompatibleData(pluginRelease)
    const standaloneEntry =
      pluginRelease?.entry ?? resolve(sharedDir, release.directory, "server.js")
    if (!(await exists(standaloneEntry)))
      throw Object.assign(new Error(`缺少工作台制品入口：${standaloneEntry}`), {
        category: "config_error",
      })
    const rpc = await startWorkbenchRpc(callPlugin)
    try {
      const proc = await launchChild(
        port,
        standaloneEntry,
        release.buildId,
        rpc
      )
      childRpc = rpc
      return proc
    } catch (error) {
      rpc.close()
      throw error
    }
  }

  const launchChild = async (port, standaloneEntry, buildId, rpc) => {
    await publishRuntime()
    linkToken ||= randomBytes(24).toString("base64url")
    const env = {
      ...process.env,
      ...rpc.env,
      MOON_WORKBENCH_HOST_PID: String(process.pid),
      MOON_WORKBENCH_BUILD_ID: buildId,
      MOON_WORKBENCH_PLUGIN_CONFIG: join(plugins, "configuration.json"),
      MOON_WORKBENCH_LINK_TOKEN: linkToken || undefined,
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      MOON_DATA_DIR: resolve(plugins, ".."),
      MOON_PROJECT_DATA_DIR: resolve(plugins, ".."),
      MOON_CONVERSATIONS_DIR: join(resolve(plugins, ".."), "conversations"),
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
          // The Windows launcher uses an open stdin pipe as its lifetime signal.
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        }
      )
    } else {
      proc = spawn(process.execPath, [standaloneEntry], {
        detached: process.platform !== "win32",
        cwd: dirname(standaloneEntry),
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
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
      rpc.close()
      if (childRpc === rpc) childRpc = null
      if (child === proc) {
        child = null
        running = false
        attempted = false
        if (!closed && code !== 0 && code !== null) {
          category = "exited"
          issue = `独立工作台进程已退出（code=${code}）`
          void event("exited", issue)
        }
      }
    })

    const startupTimeoutMs = 25_000
    const probeTimeoutMs = 1000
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
    childRpc?.close()
    childRpc = null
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
    startedAt = new Date().toISOString()
    child = proc
    external = proc === null
    running = true
    issue = ""
  }

  async function releaseUnused() {
    if (moduleNames().size > 0 || guard || closed || development) return
    // 所有工作台模块均已停用：回收 Moon 自启的子进程，不干涉外部进程。
    await changing?.catch(() => {})
    await connecting
    if (moduleNames().size > 0 || guard || closed || development) return
    if (!external && child) {
      releasing = stopIdleChild().finally(() => {
        releasing = undefined
      })
      try {
        await releasing
      } catch (error) {
        // A late write can defer automatic recycling after a committed disable.
        if (child) {
          issue = error.message
          return
        }
        throw error
      }
      await event("stopped")
    } else if (external) {
      external = false
      running = false
      notifyAvailability()
    }
    attempted = false
    issue = ""
  }

  async function assertIdle(module = "*") {
    if (!child && !development) return
    let body
    if (development) {
      body = (await developmentHealth(development.port, 5000, development)).body
    } else {
      const response = await fetch(`${baseUrl()}/api/health`, {
        headers: requestHeaders(),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      })
      body = response.ok && (await response.json())
    }
    const count =
      module === "*"
        ? body.activeWrites
        : (body.moduleWrites?.[module] ?? body.activeWrites)
    check(
      count === 0,
      "工作台仍有写请求或后台任务，或无法确认空闲，请稍后重试。"
    )
  }

  async function withIdle(module, action) {
    if (!module) return action()
    check(!guard, "工作台正在变更，请稍后重试。")
    guard = module
    try {
      await connecting
      await publishRuntime()
      await assertIdle(module)
      return await action()
    } finally {
      guard = ""
      await publishRuntime()
    }
  }

  const stopIdleChild = () => (child ? withIdle("*", stopChild) : stopChild())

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
    await stopIdleChild()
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
    if (closed || changing || guard === "*" || recovery || unverifiedData)
      return false
    if (development) {
      external = true
      const previous = running
      running = await probeHealth(development.port, 5000)
      if (previous !== running) notifyAvailability()
      issue = running ? "" : "关联的 Next 开发服务已断开。"
      return running
    }
    if (connecting) return connecting
    if (attempted) {
      const port = settings.port
      // A live developer server can take several seconds to answer while compiling or indexing.
      const healthy = await probeHealth(port, 10_000)
      if (closed || changing || settings.port !== port) return false
      const previous = running
      if (healthy && !child && !external) adopt(null)
      running = healthy
      if (previous !== running) notifyAvailability()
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
        attempted = false
        await event("start_failed", issue)
        return false
      }
    })().finally(() => {
      connecting = undefined
    })
    return connecting
  }

  const statusValue = async (kind, healthy) => ({
    running: healthy,
    url: healthy && kind ? (await invitationUrl(`/${kind}`)).href : "",
    port: currentPort(),
    revision: settings.revision,
    issue:
      issue ||
      (external && !healthy ? "外部工作台连接已断开，请重新连接。" : ""),
    logIssue: logs?.issue || "",
  })

  const change = (action) => {
    if (changing || guard || closed) {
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
        notifyAvailability()
      })
    return changing
  }

  function forModule(kind, operationsSpec) {
    let paused = false
    const moduleToken = Symbol(kind)
    if (kind) activeModules.add(moduleToken)
    const operation = (name, action) => ({
      ...operationsSpec[name],
      async execute(input, _context, signal) {
        if (paused || closed) throw new Error("插件已暂停或停止。")
        return { value: await action(input, signal) }
      },
    })

    const baseOperations = {
      status: operation("status", async () => {
        if (kind) return statusValue(kind, await ensureRunning())
        await loadSettings()
        return statusValue(kind, running && (await probeHealth()))
      }),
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
            await stopIdleChild()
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
        issue || (running ? `共享工作台 ${currentPort()}` : "按需连接"),
      quiesce() {
        paused = true
      },
      resume() {
        paused = false
      },
      async close() {
        paused = true
        if (!activeModules.delete(moduleToken) || activatingGroup) return
        await releaseUnused()
      },
    }
  }

  return {
    checkCompatibleData,
    get managedRunning() {
      return Boolean(child)
    },
    resumeManaged() {
      return change(async () => {
        if (child || development) return
        adopt(await connect(settings.port))
        attempted = true
      })
    },
    stopManaged(instance) {
      return change(async () => {
        if (
          external &&
          !development &&
          !child &&
          instance === `external:${startedAt}`
        ) {
          external = false
          running = false
          attempted = false
          return
        }
        check(
          child &&
            !external &&
            !development &&
            `${child.pid}:${startedAt}` === instance,
          "共享工作台实例已变化，请刷新。"
        )
        await stopIdleChild()
        attempted = false
        issue = ""
      })
    },
    assertGroupIdle: () => assertIdle(),
    withIdle,
    releaseUnused,
    async checkDirectory(module, directory) {
      if (Object.hasOwn(dataDirs, module))
        await checkCompatibleData(pluginRelease, { module, directory })
    },
    get developmentConnected() {
      return !!development
    },
    async installedBuildId() {
      try {
        return (await installedRelease())?.buildId ?? ""
      } catch (error) {
        if (error.code === "ENOENT") return ""
        throw error
      }
    },
    async dependencyStatus() {
      const installedBuildId = await this.installedBuildId()
      const candidate = development
      const developmentConnected = Boolean(
        candidate && (await probeInstance(candidate.port, 5000, candidate))
      )
      const snapshot = this.runtimeSnapshot()[0]
      return {
        dataRoot: resolve(plugins, ".."),
        ...(installedBuildId && { installedBuildId }),
        ...(candidate && {
          developmentId: candidate.identity,
          developmentPort: candidate.port,
        }),
        ...(managedDev && { managedRepository: managedDev.repository }),
        developmentConnected,
        running: candidate ? developmentConnected : running,
        statusLabel: snapshot?.statusLabel ?? "已停止",
      }
    },
    async connectDevelopment(
      port,
      expectedInstance = undefined,
      repository = undefined,
      beforeDetach = undefined
    ) {
      return change(async () => {
        if (
          repository &&
          managedDev?.repository === repository &&
          development &&
          (await probeInstance(development.port, 5000, development))
        )
          return
        check(
          !port || !development || (!repository && !managedDev),
          "请先断开当前工作台开发服务。"
        )
        let launched = null
        try {
          if (repository) {
            check(!recovery && !unverifiedData, "请先完成共享工作台迁移恢复。")
            launched = await launchDevelopment(repository, port)
          }
          if (expectedInstance !== undefined)
            check(
              development?.identity === expectedInstance,
              "工作台连接已变化，请刷新。"
            )
          if (!port && !development) return
          check(!recovery && !unverifiedData, "请先完成共享工作台迁移恢复。")
          let candidate = null
          if (port) {
            const result = await developmentHealth(
              port,
              launched ? 90000 : 30000,
              null
            ).catch((error) => {
              if (error.code === "ENOENT")
                throw new Error(
                  "未找到当前用户的工作台实例，请重启工作台开发服务。"
                )
              if (launched && error.name === "TimeoutError")
                throw new Error(
                  "开发工作台已监听端口，但首次编译或健康检查超时。请查看 apps/workbench/.dev/next/19831/dev/logs。"
                )
              if (
                error instanceof TypeError ||
                error instanceof SyntaxError ||
                error.name === "TimeoutError"
              )
                throw new Error(
                  "无法连接工作台，请检查启动命令和本机地址后重试。"
                )
              throw error
            })
            check(
              matchingProcess(result.body, port, result.candidate, null),
              "工作台数据目录或模块与当前 Moon 不匹配，请检查开发服务的数据目录。"
            )
            await checkCompatibleData(null)
            check(
              result.body.activeWrites === 0,
              "开发工作台仍有写请求或后台任务，请稍后重试。"
            )
            check(
              !launched || result.candidate.identity === launched.identity,
              "工作台实例不匹配，请更新插件仓库的 dev.mjs 后重试。"
            )
            candidate = result.candidate
          }
          if (candidate && candidate.token === development?.token) return
          const file =
            candidate &&
            join(
              invitations,
              `rpc-${createHash("sha256").update(candidate.token).digest("hex")}.json`
            )
          // Freeze the incoming standalone server before switching its data roots.
          if (file) await replaceJson(file + ".pending", { pid: process.pid })
          try {
            if (candidate) {
              const { body } = await developmentHealth(port, 5000, candidate)
              check(body.activeWrites === 0, "开发工作台仍有任务，请稍后重试。")
            }
            if (child) await stopIdleChild()
            const detach = async () => {
              await beforeDetach?.()
              await detachDevelopmentRpc()
            }
            if (development && !(await portIsFree(development.port)))
              await withIdle("*", detach)
            else await detach()
            development = null
            external = false
            running = false
            if (candidate) {
              const nonce = randomBytes(32).toString("base64url")
              const sign = (text) =>
                createHmac("sha256", candidate.token)
                  .update(text)
                  .digest("base64url")
              const rpc = await startWorkbenchRpc(
                callPlugin,
                sign(`rpc:${nonce}`)
              )
              try {
                // The paired dev server has the link token. Never persist its RPC credential.
                const url = rpc.env.MOON_CORE_RPC_URL
                const signature = sign(`endpoint:${nonce}:${url}`)
                await publishRuntime()
                await replaceJson(file, {
                  url,
                  nonce,
                  signature,
                  pid: process.pid,
                })
                developmentRpc = { file, rpc }
              } catch (error) {
                rpc.close()
                throw error
              }
            }
            development = candidate
            managedDev = launched
            external = Boolean(candidate)
            running = Boolean(candidate)
            attempted = false
            issue = ""
          } finally {
            if (file) await unlink(file + ".pending")
          }
        } finally {
          if (launched && launched !== managedDev)
            await stopDevelopment(launched)
        }
      })
    },
    async removeInstalledRelease() {
      await change(async () => {
        check(!recovery && !unverifiedData, "请先完成共享工作台迁移恢复。")
        if (child) await stopIdleChild()
        pickRelease(null)
      })
    },
    async selectRelease(
      release,
      { startup = false, journal = undefined, group = undefined } = {}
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
        await checkCompatibleData(release)
        const previous = pluginRelease
        const previousToken = linkToken
        const restart = !!child
        if (restart) await stopIdleChild()
        try {
          pickRelease(release)
          if (group || (release && restart && moduleNames().size)) {
            adopt(await connect(settings.port))
            attempted = true
          }
          if (group) {
            const response = await fetch(`${baseUrl()}/api/health`, {
              headers: requestHeaders(),
              redirect: "error",
              signal: AbortSignal.timeout(5000),
            })
            const body = await response.json()
            check(
              response.ok &&
                body.buildId === release.buildId &&
                group.modules.every((id) => body.modules?.includes(id)),
              "候选工作台未提供组合所需的模块。"
            )
            activatingGroup = true
            try {
              await group.activate()
            } finally {
              activatingGroup = false
            }
          }
          if (journal) await journal.commit()
        } catch (error) {
          await stopChild()
          pickRelease(previous)
          linkToken = previousToken
          if (restart) {
            try {
              await checkCompatibleData(previous)
              adopt(await connect(settings.port))
              attempted = true
            } catch (failure) {
              rememberIssue(failure)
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
        if (!reason && child) await stopIdleChild()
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
    notifyAvailability,
    get availableForEvents() {
      return running && !changing && !closed
    },
    observeAvailability(listener) {
      observers.add(listener)
      return () => observers.delete(listener)
    },
    async openPage(path) {
      if (!(await ensureRunning()))
        throw new Error(issue || "共享工作台未就绪，请检查服务状态。")
      const url = new URL(await verifiedSessionUrl(path))
      return { url: url.href }
    },
    /** @param {{ port?: number, revision?: number }} input */
    async serviceControl(action, input, signal) {
      const service = forModule(undefined, {})
      const result = await service.baseOperations[action].execute(
        input,
        undefined,
        signal
      )
      return result.value
    },
    runtimeSnapshot() {
      if (!moduleNames().size && !running && !issue && !recovery) return []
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
          ...(running && !development && startedAt && { startedAt }),
          activeModules: [...moduleNames()],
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
      closing = (async () => {
        await changing?.catch(() => {})
        await connecting
        await releasing
        await detachDevelopmentRpc()
        await stopChild()
        await unlink(runtimeFile).catch(() => {})
        if (attempted) await event("stopped")
      })()
      return closing
    },
  }
}

import { spawn } from "node:child_process"
import spawnCommand from "cross-spawn"
import { randomUUID } from "node:crypto"
import { createServer } from "node:net"
import { PassThrough } from "node:stream"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { redactSensitive } from "./redact.mjs"
import { bounded, settle } from "./plugin-scope.mjs"

// 健康接口超时也可能是端口已占用。只有成功绑定回环地址才尝试启动。
export async function portIsFree(port) {
  const listener = createServer()
  return new Promise((done, reject) => {
    listener.once("error", (error) => {
      if ("code" in error && error.code === "EADDRINUSE") done(false)
      else reject(error)
    })
    listener.listen({ host: "127.0.0.1", port, exclusive: true }, () =>
      listener.close(() => done(true))
    )
  })
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if (error.code === "ESRCH") return false
    throw error
  }
}
export async function killProcessTree(child, graceMs = 2000, managed = false) {
  if (!child?.pid) return
  if (process.platform !== "win32") {
    if (!signalGroup(child.pid, "SIGTERM")) return
    const until = Date.now() + graceMs
    while (Date.now() < until && signalGroup(child.pid, 0)) await delay(25)
    if (!signalGroup(child.pid, "SIGKILL")) return
    const deadline = Date.now() + 1500
    while (signalGroup(child.pid, 0)) {
      if (Date.now() >= deadline) throw new Error("进程组退出未确认。")
      await delay(25)
    }
    return
  }
  if (child.exitCode !== null || child.signalCode) return
  if (managed) {
    child.kill()
    return
  }
  await new Promise((resolve, reject) => {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
    killer.once("error", reject)
    killer.once("close", (code) =>
      code && child.exitCode === null && !child.signalCode
        ? reject(new Error("进程树终止失败。"))
        : resolve()
    )
  })
}

function launch(spec, managed, pipe) {
  const child = spawnCommand(
    managed ? process.env.MOON_DESKTOP_EXECUTABLE : spec.binary,
    managed
      ? [
          "--moon-managed-child",
          "--stdin-mode=" + (pipe ? "pipe" : "null"),
          ...(spec.filePin
            ? ["--pin-file", spec.filePin.path, spec.filePin.sha256]
            : []),
          "--",
          spec.binary,
          ...(spec.args ?? []),
        ]
      : (spec.args ?? []),
    {
      cwd: spec.cwd,
      env: {
        ...process.env,
        ...spec.env,
        ...(managed && {
          MOON_BACKEND_PID: String(process.pid),
          MOON_DESKTOP_PID: process.env.MOON_DESKTOP_PID,
        }),
      },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: [managed || pipe ? "pipe" : "ignore", "pipe", "pipe"],
    }
  )
  const stdout = new PassThrough()
  let pid = managed ? undefined : child.pid
  let header = Buffer.alloc(0)
  let accept, reject
  const ready = new Promise((yes, no) => {
    accept = yes
    reject = no
  })
  child.once("spawn", () => {
    if (!managed) accept()
  })
  child.on("error", reject)
  child.stdin?.on("error", (error) => {
    if (error.code !== "EPIPE") reject(error)
  })
  child.stdout.on("data", (chunk) => {
    if (managed && !pid) {
      const end = chunk.indexOf(10)
      if (header.length + (end < 0 ? chunk.length : end) > 64) {
        reject(new Error("无效的受管握手。"))
        return
      }
      header = Buffer.concat([header, end < 0 ? chunk : chunk.subarray(0, end)])
      if (end < 0) return
      const match = /^MOON_MANAGED_PID=([1-9]\d*)\r?$/.exec(
        header.toString("latin1")
      )
      if (!match) {
        reject(new Error("受管握手失败。"))
        return
      }
      pid = Number(match[1])
      accept()
      chunk = chunk.subarray(end + 1)
    }
    if (chunk.length && !stdout.write(chunk)) {
      child.stdout.pause()
      stdout.once("drain", () => child.stdout.resume())
    }
  })
  child.stdout.once("end", () => stdout.end())
  const done = new Promise((resolve) => {
    child.once("close", (code, signal) => {
      reject(new Error("程序在受管启动完成前退出。"))
      resolve({ code, signal })
    })
  })
  return {
    child,
    stdout,
    ready,
    done,
    get pid() {
      return pid
    },
  }
}

function collector(limit, tail, overflow) {
  let chunks = [],
    bytes = 0
  return {
    append(chunk) {
      if (!tail && bytes + chunk.length > limit) {
        overflow()
        return
      }
      chunks.push(chunk)
      bytes += chunk.length
      while (bytes > limit) {
        const excess = bytes - limit
        if (excess < chunks[0].length) {
          chunks[0] = Buffer.from(chunks[0].subarray(excess))
          bytes = limit
        } else bytes -= chunks.shift().length
      }
    },
    buffer: () => Buffer.concat(chunks, bytes),
  }
}

export function createPluginProcesses(pluginId, scope) {
  const records = new Map()
  const recentCrashes = new Map()
  function start(spec, kind, internal) {
    const duringClose = internal === "close"
    if (duringClose ? scope.phase !== "closing" : !internal || scope.isClosed())
      scope.guard()
    const long = kind === "supervised"
    const managed = Boolean(
      (spec.requireManaged || (spec.managed ?? long)) &&
      process.platform === "win32" &&
      process.env.MOON_DESKTOP_EXECUTABLE &&
      process.env.MOON_DESKTOP_PID
    )
    if (
      spec.filePin &&
      (!managed ||
        typeof spec.filePin.path !== "string" ||
        !/^[a-f0-9]{64}$/.test(spec.filePin.sha256))
    )
      throw new Error("文件锁定需要 Windows 受管进程及有效的文件摘要。")
    if (spec.requireManaged && !managed)
      throw Object.assign(new Error("当前运行环境没有 Moon 进程树回收保护。"), {
        processState: "not_started",
      })
    const pipe = spec.stdinMode === "pipe" || spec.stdinText !== undefined
    for (const limit of [
      spec.maxStdoutBytes,
      spec.maxStderrBytes,
      spec.graceMs,
      spec.timeoutMs,
      spec.startupTimeoutMs,
    ]) {
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))
        throw new Error("进程参数上限无效。")
    }
    if (long && (typeof spec.name !== "string" || !spec.name))
      throw new Error("常驻进程名称不能为空。")
    if (
      !long &&
      spec.onQuiesce !== undefined &&
      !["cancel", "keep"].includes(spec.onQuiesce)
    )
      throw new Error("命令冻结策略无效。")
    const raw = launch(spec, managed, pipe)
    const id = randomUUID()
    const name = long ? spec.name : spec.label || "CLI"
    const policy = spec.onQuiesce ?? "cancel"
    const startedAt = new Date().toISOString()
    const stderr = collector(
      spec.maxStderrBytes ?? (long ? 4096 : 32768),
      long || spec.outputMode === "tail",
      () => {
        controller.abort(
          Object.assign(new Error("程序错误输出超过上限。"), {
            code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
          })
        )
      }
    )
    raw.child.stderr.on("data", (chunk) => {
      stderr.append(chunk)
      spec.onOutput?.(chunk.toString(), "stderr")
    })
    let state = "starting",
      stopping,
      lines
    const controller = new AbortController()
    const signal = AbortSignal.any([
      controller.signal,
      ...(duringClose ? [] : [scope.signal]),
      ...(spec.signal ? [spec.signal] : []),
    ])
    const abort = () => controller.abort(new Error("插件进程已取消。"))
    const handle = {
      id,
      name,
      get state() {
        return state
      },
      get pid() {
        return raw.pid
      },
      stdin: pipe ? raw.child.stdin : null,
      async write(data, requestSignal) {
        const stdin = handle.stdin
        if (typeof data !== "string")
          throw new Error("子进程输入必须为 UTF-8 文本。")
        const size = Buffer.byteLength(data)
        if (size > 256 * 1024) throw new Error("子进程输入超过 256 KB。")
        if (
          !stdin?.writable ||
          ["stopping", "stopped", "crashed"].includes(state)
        )
          throw new Error("受管子进程输入通道已关闭。")
        if (stdin.writableLength + size > 512 * 1024)
          throw new Error("受管子进程输入缓冲区已满。")
        const done = requestSignal
          ? AbortSignal.any([requestSignal, signal])
          : signal
        done.throwIfAborted()
        await new Promise((resolve, reject) => {
          const abort = () => reject(done.reason)
          done.addEventListener("abort", abort, { once: true })
          const finish = (error) => {
            done.removeEventListener("abort", abort)
            if (error) reject(error)
            else resolve()
          }
          try {
            stdin.write(data, "utf8", finish)
          } catch (error) {
            finish(error)
          }
        })
      },
      stdout: raw.stdout,
      stderr: raw.child.stderr,
      get stderrTail() {
        return stderr.buffer().toString()
      },
      done: raw.done,
      onLine(fn) {
        lines ??= createInterface({ input: raw.stdout })
        lines.on("line", fn)
        return () => lines.off("line", fn)
      },
      stop() {
        abort()
        if (stopping) return stopping
        if (["stopped", "crashed"].includes(state)) return raw.done
        state = "stopping"
        raw.stdout.resume()
        stopping = (async () => {
          if (!raw.child.pid) {
            await bounded(raw.done, 2000, "进程回收未确认。")
            state = "stopped"
            if (!record.restartPending) records.delete(id)
            return
          }
          const grace = spec.graceMs ?? 2000
          if (
            process.platform !== "win32" &&
            !spec.gracefulStop &&
            raw.child.pid
          )
            signalGroup(raw.child.pid, "SIGTERM")
          try {
            await bounded(
              Promise.all([
                raw.done,
                Promise.resolve().then(() =>
                  spec.gracefulStop
                    ? spec.gracefulStop(handle)
                    : raw.child.stdin?.end()
                ),
              ]),
              grace
            )
          } catch {
            /* Continue to forced tree cleanup. */
          }
          await bounded(killProcessTree(raw.child, 0, managed), 2000)
          await bounded(raw.done, 2000, "进程回收未确认。")
          state = "stopped"
          if (!record.restartPending) records.delete(id)
        })().catch((error) => {
          stopping = undefined
          throw error
        })
        return stopping
      },
    }
    const record = {
      handle,
      spec,
      kind,
      policy,
      abort,
      summary: () => ({
        id,
        pluginId,
        name: redactSensitive(name).slice(0, 120),
        kind,
        ...(raw.pid && { pid: raw.pid }),
        state,
        managed,
        onQuiesce: policy,
        startedAt,
        errorCategory: state === "crashed" ? "exited" : "none",
      }),
    }
    records.set(id, record)
    raw.done.then(({ code }) => {
      if (state === "stopping") return
      state = code === 0 ? "stopped" : "crashed"
      if (long && state === "crashed") {
        // Keep only diagnostic data. A dead service must release its name.
        recentCrashes.delete(name)
        recentCrashes.set(name, record.summary())
        if (recentCrashes.size > 32)
          recentCrashes.delete(recentCrashes.keys().next().value)
      }
      if (!long || !record.restartPending) records.delete(id)
    })
    const wait = async (fn, ms) => {
      let listener
      try {
        signal.throwIfAborted()
        return await bounded(
          Promise.race([
            fn(),
            new Promise((_, reject) => {
              listener = () => reject(signal.reason)
              signal.addEventListener("abort", listener, { once: true })
              if (signal.aborted) listener()
            }),
          ]),
          ms,
          name + "执行超时。"
        )
      } catch (error) {
        try {
          await handle.stop()
        } catch (cleanup) {
          throw new AggregateError(
            [error, cleanup],
            error.message + "；进程回收未确认。",
            { cause: cleanup }
          )
        }
        throw error
      } finally {
        if (listener) signal.removeEventListener("abort", listener)
      }
    }
    return {
      raw,
      handle,
      record,
      wait,
      signal,
      running: () => {
        if (state === "starting") state = "running"
      },
    }
  }
  async function exec(spec, internal = false) {
    if (spec.encoding === "buffer" && spec.outputMode === "tail")
      throw new Error("二进制输出须完整接收。")
    spec.signal?.throwIfAborted()
    const begin = Date.now()
    const p = start(spec, "exec", internal)
    let overflow
    const out = collector(
      spec.maxStdoutBytes ?? 16 * 1024 * 1024,
      spec.outputMode === "tail",
      () => {
        overflow = Object.assign(new Error("程序输出超过上限。"), {
          code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        })
        p.record.abort()
      }
    )
    p.raw.stdout.on("data", (chunk) => {
      out.append(chunk)
      spec.onOutput?.(chunk.toString(), "stdout")
    })
    try {
      return await p.wait(async () => {
        await p.raw.ready
        p.running()
        if (spec.stdinText !== undefined) p.handle.stdin.end(spec.stdinText)
        const { code } = await p.raw.done
        const bytes = out.buffer()
        return {
          code: code ?? 1,
          stdout: spec.encoding === "buffer" ? bytes : bytes.toString(),
          stderr: p.handle.stderrTail,
          durationMs: Date.now() - begin,
        }
      }, spec.timeoutMs ?? 30000)
    } catch (error) {
      if (error instanceof AggregateError) throw error
      const failure = overflow ?? error
      if (!spec.filePin) throw failure
      // wait() has completed stop() here. A missing handshake alone does not
      // establish that no script ran when a timeout or cancellation raced it.
      const notStarted =
        ["ENOENT", "EACCES"].includes(failure.code) ||
        (failure.message === "程序在受管启动完成前退出。" && !p.raw.pid)
      throw Object.assign(new Error(failure.message, { cause: failure }), {
        code: failure.code,
        processState: notStarted ? "not_started" : "stopped",
      })
    }
  }
  async function supervise(spec, internal = false, slot) {
    if (!["keep", "stop"].includes(spec.onQuiesce))
      throw new Error("常驻进程须声明冻结策略。")
    if (
      [...records.values()].some(
        (r) => r.kind === "supervised" && r.spec.name === spec.name
      )
    )
      throw new Error("同名进程已登记。")
    spec.signal?.throwIfAborted()
    const p = start(spec, "supervised", internal)
    slot ??= {}
    slot.current = p.handle
    slot.restart ??= (internal = false) => {
      if (slot.restarting) return slot.restarting
      slot.restarting = (async () => {
        if (!internal) scope.guard()
        await slot.current.stop()
        const previous = records.get(slot.current.id)
        records.delete(slot.current.id)
        try {
          await supervise(spec, internal, slot)
        } catch (error) {
          if (previous?.restartPending) {
            slot.current = previous.handle
            records.set(previous.handle.id, previous)
          }
          throw error
        }
      })().finally(() => {
        slot.restarting = undefined
      })
      return slot.restarting
    }
    p.record.restart = () => slot.restart(true)
    p.handle.restart = () => slot.restart()
    recentCrashes.delete(spec.name)
    let readySettled = false
    const ready = p.raw.ready.then(() => {
      p.signal.throwIfAborted()
      return spec.ready?.(p.handle, p.signal)
    })
    ready.catch(() => {})
    await p.wait(
      () =>
        Promise.race([
          ready.finally(() => {
            readySettled = true
          }),
          p.raw.done.then(async () => {
            await new Promise((resolve) => setImmediate(resolve))
            if (readySettled) return
            throw new Error("程序在就绪前退出。")
          }),
        ]),
      spec.startupTimeoutMs ?? 15000
    )
    p.running()
    return new Proxy(
      {},
      {
        get: (_, key) =>
          key === "restart" ? () => slot.restart() : slot.current[key],
      }
    )
  }
  const each = (fn, message) =>
    settle(
      [...records.values()].map((r) => () => fn(r)),
      message
    )
  return {
    processes: {
      exec: (spec) => exec(spec),
      supervise: (spec) => supervise(spec),
    },
    execForTask: (spec) => exec(spec, spec.onQuiesce === "keep"),
    execForClose: (spec) => exec(spec, "close"),
    summary: () => [
      ...[...records.values()].map((r) => r.summary()),
      ...recentCrashes.values(),
    ],
    stop: (all) => {
      if (all) recentCrashes.clear()
      return each((r) => {
        if (!all && r.policy === "keep") return
        r.restartPending = !all && r.spec.onResume === "restart"
        return r.handle.stop()
      }, "插件进程未全部退出。")
    },
    resume: () =>
      each(
        (r) =>
          r.restartPending && r.handle.state === "stopped"
            ? r.restart()
            : undefined,
        "常驻进程恢复失败。"
      ),
  }
}

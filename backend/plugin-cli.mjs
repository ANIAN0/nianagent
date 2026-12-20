import { createHash } from "node:crypto"
import lockfile from "proper-lockfile"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { replaceJson, withAcquiredLock } from "./atomic-file.mjs"
import { createPluginProcesses } from "./plugin-processes.mjs"
import { check, safeError } from "./plugin-primitives.mjs"
import { createPluginScope } from "./plugin-scope.mjs"

export class PluginCli {
  constructor(directory) {
    this.directory = join(directory, "cli-receipts")
    this.scope = createPluginScope()
    this.processes = createPluginProcesses("plugin-cli", this.scope.scope)
    this.running = new Map()
  }

  path(callId) {
    check(/^[a-f0-9-]{36}$/.test(callId), "CLI 调用 ID 无效。")
    return join(this.directory, `${callId}.json`)
  }

  async stored(callId) {
    try {
      const saved = JSON.parse(await readFile(this.path(callId), "utf8"))
      return saved.receipt ? saved : { receipt: saved }
    } catch (error) {
      if (error.code === "ENOENT") return undefined
      throw error
    }
  }

  async status(callId) {
    const receipt = (await this.stored(callId))?.receipt
    check(receipt, "没有找到此 CLI 调用回执。")
    if (receipt.outcome === "running" && !this.running.has(callId))
      return {
        ...receipt,
        outcome: "unknown",
        message: "宿主曾受理此调用，进程结果尚未确认。",
      }
    return receipt
  }

  async run(entry, build, name, args, callId, validate, signal) {
    const cli = Object.hasOwn(build.cli, name) && build.cli[name]
    check(
      cli && (args.length === 0 || cli.forwardArgs === true),
      "此版本没有声明对应 CLI 或不接受调用参数。"
    )
    check(
      args.every((argument) => !argument.includes("\0")),
      "CLI 参数不能包含空字符。"
    )
    const file = this.path(callId)
    // Bind retries to the exact build and argv without storing raw arguments.
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([entry.id, build.buildId, name, args]))
      .digest("hex")
    const pending = this.running.get(callId)
    if (pending) {
      check(
        pending.fingerprint === fingerprint,
        "该调用 ID 已被另一个 CLI 操作使用。"
      )
      return pending.result
    }
    const result = this.execute(
      file,
      fingerprint,
      {
        callId,
        pluginId: entry.id,
        command: name,
        buildId: build.buildId,
        outcome: "running",
      },
      build,
      cli,
      args,
      validate,
      signal
    )
    this.running.set(callId, {
      pluginId: entry.id,
      build,
      fingerprint,
      result,
    })
    try {
      return await result
    } finally {
      this.running.delete(callId)
    }
  }

  async execute(
    file,
    fingerprint,
    receipt,
    build,
    cli,
    args,
    validate,
    signal
  ) {
    await mkdir(this.directory, { recursive: true })
    const unlock = await lockfile.lock(file, { realpath: false, retries: 2 })
    return withAcquiredLock(unlock, async (committed) => {
      const saved = await this.stored(receipt.callId)
      if (saved) {
        const prior = saved.receipt
        check(
          prior.pluginId === receipt.pluginId &&
            prior.command === receipt.command &&
            prior.buildId === receipt.buildId &&
            (!saved.fingerprint || saved.fingerprint === fingerprint),
          "该调用 ID 已被另一个 CLI 操作使用。"
        )
        return prior.outcome === "running"
          ? { ...prior, outcome: "unknown", message: "曾受理此调用，未重发。" }
          : prior
      }
      validate()
      signal?.throwIfAborted()
      await replaceJson(file, { fingerprint, receipt }, { signal })
      committed()
      let result
      try {
        if (signal?.aborted) {
          result = {
            ...receipt,
            outcome: "cancelled",
            message: "进程启动前已取消。",
          }
        } else {
          const node = cli.runtime === "node"
          const execution = await this.processes.processes.exec({
            binary: node ? process.execPath : cli.executable,
            args: [
              ...(node ? [cli.executable] : []),
              ...(cli.args ?? []),
              ...args,
            ],
            cwd: build.root,
            signal,
            // A user-opened desktop window outlives its short-lived launcher.
            // Keep normal CLI trees in the Windows job.
            managed: receipt.command !== "open-application",
            onQuiesce: "keep",
            label: receipt.command,
            timeoutMs: cli.timeoutMs,
            maxStdoutBytes: 1024 * 1024,
          })
          result = {
            ...receipt,
            ...execution,
            outcome: execution.code === 0 ? "completed" : "failed",
          }
        }
      } catch (error) {
        result = {
          ...receipt,
          outcome:
            signal?.aborted && cli.sideEffects === false
              ? "cancelled"
              : "unknown",
          message: safeError(error),
        }
      }
      await replaceJson(file, { fingerprint, receipt: result })
      return result
    })
  }

  async close() {
    this.scope.transition("closing")
    await this.processes.stop(true)
    await Promise.allSettled(
      [...this.running.values()].map((item) => item.result)
    )
  }
}

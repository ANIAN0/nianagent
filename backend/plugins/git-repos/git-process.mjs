import { spawn } from "node:child_process"

// Only diagnostic tails are needed, even when git transfers large packs.
export function runGitProgram(command, args, { cwd, signal } = {}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GH_PROMPT_DISABLED: "1",
      },
    })
    let stdout = ""
    let stderr = ""
    const abort = () => {
      if (!child.pid || child.exitCode !== null) return
      if (process.platform === "win32") {
        const killer = spawn(
          "taskkill",
          ["/pid", String(child.pid), "/t", "/f"],
          {
            windowsHide: true,
            stdio: "ignore",
          }
        )
        killer.on("error", () => child.kill())
      } else {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          /* Already stopped. */
        }
      }
    }
    signal?.addEventListener("abort", abort, { once: true })
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-65536)
    })
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-8192)
    })
    child.on("error", reject)
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort)
      if (signal?.aborted) reject(signal.reason)
      else if (code === 0) resolve(stdout.trim())
      else
        reject(
          Object.assign(new Error(stderr.trim() || command + " 执行失败"), {
            stderr,
            code,
          })
        )
    })
  })
}

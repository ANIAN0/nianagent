import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  stat,
  rename,
  writeFile,
  rm,
} from "node:fs/promises"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Agent, EnvHttpProxyAgent, fetch as httpFetch } from "undici"
import { readPluginBuild } from "./plugin-builds.mjs"

const versionPattern = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/
const pluginId = /^[a-z][a-z0-9-]{0,63}$/
const safeName = /^\w[\w.-]*$/

// Pi can replace the process-wide fetch dispatcher after the market opens.
const marketDispatcher =
  process.env.NODE_USE_ENV_PROXY === "1" ? new EnvHttpProxyAgent() : new Agent()

export function fetchMarketResource(url, options) {
  return httpFetch(url, { ...options, dispatcher: marketDispatcher })
}

const publicReleases = new Map()
const catalogDocuments = new Map()

async function lookupRelease(repository, tag) {
  const api = "https://api.github.com/repos/" + repository
  const responses = await Promise.all(
    ["releases/tags", "commits"].map((endpoint) =>
      fetchMarketResource(`${api}/${endpoint}/${tag}`, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(20000),
      }).catch(() => null)
    )
  )
  if (responses.some((response) => !response?.ok)) return null
  const [release, commit] = await Promise.all(
    responses.map((response) => response.json())
  )
  return { release, commit: commit.sha }
}

export async function downloadAsset(
  url,
  staging,
  name,
  shared,
  requestSignal,
  asset,
  report,
  fetchResource = fetchMarketResource
) {
  const controller = new AbortController()
  const stalled = Object.assign(new Error("下载等待超时"), {
    code: "ASSET_IDLE_TIMEOUT",
  })
  const timer = setTimeout(() => controller.abort(stalled), 45_000).unref()
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, controller.signal])
    : controller.signal
  let received = 0
  try {
    const target = join(staging, name)
    const digest = asset?.digest
    const resumable =
      /^sha256:[0-9a-f]{64}$/.test(digest ?? "") &&
      Number.isSafeInteger(asset?.size) &&
      asset.size > 0
    const partial = resumable
      ? join(dirname(staging), digest.slice(7) + ".part")
      : target
    if (resumable) {
      received = await stat(partial)
        .then((s) => s.size)
        .catch((error) => {
          if (error.code !== "ENOENT") throw error
          return 0
        })
      if (received > asset.size) {
        await rm(partial)
        received = 0
      }
    }
    if (!resumable || received !== asset.size) {
      const headers = { "accept-encoding": "identity" }
      if (received) headers.Range = `bytes=${received}-`
      const download = await fetchResource(url, { signal, headers })
      const append =
        received > 0 &&
        download.status === 206 &&
        download.headers.get("content-range") ===
          `bytes ${received}-${asset.size - 1}/${asset.size}`
      if ((!append && download.status !== 200) || !download.body) {
        if (received && [206, 416].includes(download.status))
          await rm(partial, { force: true })
        await download.body?.cancel().catch(() => {})
        throw Object.assign(
          new Error(
            `GitHub 发布附件下载失败（HTTP ${download.status}）：${name}。`
          ),
          { code: `HTTP_${download.status}` }
        )
      }
      if (!append) received = 0
      report?.("下载", received, asset?.size ?? 0)
      timer.refresh()
      const progress = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length
          if (resumable && received > asset.size) {
            callback(new Error("下载内容超过发布附件大小。"))
            return
          }
          report?.("下载", received, asset?.size ?? 0)
          timer.refresh()
          callback(null, chunk)
        },
      })
      await pipeline(
        Readable.fromWeb(download.body),
        progress,
        createWriteStream(partial, { flags: append ? "a" : "w" }),
        { signal }
      )
    }
    clearTimeout(timer)
    if (resumable) {
      report?.("校验", received, asset.size)
      if (received < asset.size)
        throw new Error("下载中断，重试将从已保存的位置继续。")
      const hash = createHash("sha256")
      for await (const chunk of createReadStream(partial, { signal }))
        hash.update(chunk)
      if (received !== asset.size || hash.digest("hex") !== digest.slice(7)) {
        await rm(partial, { force: true })
        throw Object.assign(
          new Error("下载的制品大小或 SHA-256 校验失败，请重试。"),
          { code: "ASSET_INTEGRITY" }
        )
      }
      await rename(partial, target)
    }
    if (shared) return await readFile(target, "utf8")
  } catch (cause) {
    requestSignal?.throwIfAborted()
    if (controller.signal.aborted)
      throw new Error(
        `${name}：45 秒内未收到数据（已下载 ${received} 字节）。请检查网络或 Moon 代理设置后重试。`,
        { cause }
      )
    if (
      cause?.code === "ASSET_INTEGRITY" ||
      (typeof cause?.code === "string" && cause.code.startsWith("HTTP_"))
    )
      throw cause
    throw new Error(
      `${name}：下载未完成（已下载 ${received} 字节）。请检查网络、Moon 代理设置或本机磁盘后重试。`,
      { cause }
    )
  } finally {
    clearTimeout(timer)
  }
}

async function downloadPublicRelease(pin, staging, signal, report, resume) {
  const tag = encodeURIComponent(pin.tag)
  const key = pin.repository + "/" + tag
  signal?.throwIfAborted()
  let lookup = publicReleases.get(key)
  if (!lookup) {
    lookup = lookupRelease(pin.repository, tag).then(
      (metadata) => {
        if (!metadata) publicReleases.delete(key)
        return metadata
      },
      (error) => {
        publicReleases.delete(key)
        throw error
      }
    )
    publicReleases.set(key, lookup)
  }
  let onAbort
  const metadata = await (signal
    ? Promise.race([
        lookup,
        new Promise((_, reject) => {
          onAbort = () => reject(signal.reason)
          signal.addEventListener("abort", onAbort, { once: true })
        }),
      ]).finally(() => signal.removeEventListener("abort", onAbort))
    : lookup)
  if (!metadata) return false
  const { release, commit } = metadata
  if (
    release.draft ||
    release.tag_name !== pin.tag ||
    commit !== pin.sourceCommit
  )
    throw new Error("GitHub Release 标签提交和核心版本锁不一致。")
  for (const name of [pin.coordinate, pin.asset]) {
    const asset = release.assets?.find((item) => item.name === name)
    if (!asset || asset.state !== "uploaded")
      throw new Error("GitHub Release 缺少版本锁登记的制品。")
    const shared = name === pin.coordinate && pin.tag.startsWith("catalog-v")
    if (shared && catalogDocuments.has(key)) {
      await writeFile(join(staging, name), catalogDocuments.get(key), {
        flag: "wx",
      })
      continue
    }
    const document = await downloadAsset(
      `https://github.com/${pin.repository}/releases/download/${tag}/${encodeURIComponent(name)}`,
      staging,
      name,
      shared,
      signal,
      name === pin.asset && resume ? asset : undefined,
      name === pin.asset ? report : undefined
    )
    if (document !== undefined) catalogDocuments.set(key, document)
  }
  return true
}

const executeFile = promisify(execFile)
async function run(command, args) {
  try {
    const result = await executeFile(command, args, {
      encoding: "utf8",
      windowsHide: true,
      timeout: 180000,
      maxBuffer: 32 * 1024 * 1024,
      env:
        command === "gh" && process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN
          ? {
              ...process.env,
              GH_TOKEN: process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN,
            }
          : process.env,
    })
    return result.stdout
  } catch (error) {
    throw new Error(
      error.stderr?.trim().replace(/https?:\/\/[^\s"]+/g, "[下载地址]") ||
        command + " 操作未完成。",
      { cause: error }
    )
  }
}

export async function fetchPinnedPlugin(
  pin,
  id,
  destination,
  kind,
  buildTools = false,
  signal,
  report
) {
  if (
    !["plugin", "backend"].includes(kind) ||
    typeof id !== "string" ||
    !pluginId.test(id) ||
    !isAbsolute(destination || "")
  )
    throw new Error("需要插件 ID 和用于完整产物的绝对目录。")
  const offlineDirectory = buildTools && process.env.MOON_OFFICIAL_PLUGIN_CACHE
  if (offlineDirectory && !isAbsolute(offlineDirectory))
    throw new Error("官方插件制品缓存必须使用绝对路径。")
  if (
    !pin ||
    !versionPattern.test(pin.version) ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(pin.buildId) ||
    !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(pin.repository) ||
    !/^[a-f0-9]{40}$/.test(pin.sourceCommit) ||
    !safeName.test(pin.asset) ||
    !safeName.test(pin.coordinate) ||
    !safeName.test(pin.tag) ||
    (pin.platform !== "any" &&
      pin.platform !== `${process.platform}-${process.arch}`)
  )
    throw new Error("随包制品坐标、平台或来源提交无效。")
  destination = resolve(destination)
  const parent = dirname(destination)
  await mkdir(parent, { recursive: true })
  const staging = await mkdtemp(join(parent, ".moon-official-"))
  try {
    if (offlineDirectory) {
      await Promise.all(
        [pin.coordinate, pin.asset].map((name) =>
          copyFile(join(offlineDirectory, name), join(staging, name))
        )
      )
    } else if (
      (buildTools && process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN) ||
      !(await downloadPublicRelease(pin, staging, signal, report, !buildTools))
    ) {
      if (!buildTools)
        throw new Error("无法读取公开的插件发布，请检查连接后重试。")
      const target = (
        await run("gh", [
          "api",
          `repos/${pin.repository}/commits/${pin.tag}`,
          "--jq",
          ".sha",
        ])
      ).trim()
      if (target !== pin.sourceCommit)
        throw new Error("GitHub Release 目标提交和核心版本锁不一致。")
      await run("gh", [
        "release",
        "download",
        pin.tag,
        "--repo",
        pin.repository,
        "--pattern",
        pin.asset,
        "--pattern",
        pin.coordinate,
        "--dir",
        staging,
      ])
    }
    const document = JSON.parse(
      await readFile(join(staging, pin.coordinate), "utf8")
    )
    const coordinate = pin.tag.startsWith("catalog-v")
      ? document[kind === "backend" ? "backends" : "plugins"]?.[id]
      : document
    if (
      coordinate?.id !== id ||
      coordinate.origin !== `https://github.com/${pin.repository}` ||
      ![
        "version",
        "buildId",
        "hostRange",
        "platform",
        "sourceCommit",
        "tag",
        "asset",
      ].every((key) => coordinate[key] === pin[key])
    )
      throw new Error("发布坐标和核心版本锁不一致。")
    const archive = join(staging, pin.asset)
    signal?.throwIfAborted()
    report?.("解包", 0, 0)
    const members = (await run("tar", ["-tf", archive]))
      .split(/\r?\n/)
      .filter(Boolean)
    const types = (await run("tar", ["-tvf", archive]))
      .split(/\r?\n/)
      .filter(Boolean)
    if (
      !members.length ||
      types.length !== members.length ||
      types.some((line) => !/^[-d]/.test(line)) ||
      members.some(
        (name) =>
          isAbsolute(name) ||
          name.includes("\\") ||
          name.split("/").includes("..") ||
          name.includes(":")
      )
    )
      throw new Error("官方插件归档包含链接或无效的包内路径。")
    const unpacked = join(staging, "release")
    await mkdir(unpacked)
    await run("tar", ["-xf", archive, "-C", unpacked])
    if (!(await readdir(unpacked)).includes("package.json"))
      throw new Error("官方插件归档根目录缺少 package.json。")
    const build = await readPluginBuild(unpacked)
    if (
      build.id !== id ||
      build.buildId !== pin.buildId ||
      build.manifest.version !== pin.version
    )
      throw new Error("官方插件归档身份与版本锁不一致。")
    await rename(unpacked, destination)
    return destination
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

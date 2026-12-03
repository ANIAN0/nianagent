import { spawnSync } from "node:child_process"
import { createWriteStream } from "node:fs"
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  writeFile,
  rm,
} from "node:fs/promises"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { readPluginBuild } from "../backend/plugin-builds.mjs"

const root = resolve(import.meta.dirname, "..")
const registered = JSON.parse(
  await readFile(join(root, "official-plugin-releases.json"), "utf8")
)
export const officialPluginPins = Object.freeze(registered.plugins)
export const officialPluginBackendPins = Object.freeze(
  registered.backends || {}
)
const versionPattern = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/
const pluginId = /^[a-z][a-z0-9-]{0,63}$/
const safeName = /^\w[\w.-]*$/

const publicReleases = new Map()
const catalogDocuments = new Map()

async function lookupRelease(repository, tag) {
  const api = "https://api.github.com/repos/" + repository
  const responses = await Promise.all(
    ["releases/tags", "commits"].map((endpoint) =>
      fetch(`${api}/${endpoint}/${tag}`, {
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

async function downloadPublicRelease(pin, staging) {
  const tag = encodeURIComponent(pin.tag)
  const key = pin.repository + "/" + tag
  if (!publicReleases.has(key))
    publicReleases.set(key, lookupRelease(pin.repository, tag))
  const metadata = await publicReleases.get(key)
  if (!metadata) {
    publicReleases.delete(key)
    return false
  }
  const { release, commit } = metadata
  if (commit !== pin.sourceCommit)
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
    const download = await fetch(
      `https://github.com/${pin.repository}/releases/download/${tag}/${encodeURIComponent(name)}`,
      { signal: AbortSignal.timeout(180000) }
    ).catch(() => null)
    if (!download?.ok || !download.body)
      throw new Error(`公开制品下载失败：${name}`)
    if (shared) {
      const document = await download.text()
      await writeFile(join(staging, name), document, { flag: "wx" })
      catalogDocuments.set(key, document)
      continue
    }
    await pipeline(
      Readable.fromWeb(download.body),
      createWriteStream(join(staging, name), { flags: "wx" })
    )
  }
  return true
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 180_000,
    maxBuffer: 32 * 1024 * 1024,
    env:
      command === "gh" && process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN
        ? {
            ...process.env,
            GH_TOKEN: process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN,
          }
        : process.env,
  })
  if (result.error?.code === "ETIMEDOUT")
    throw new Error(`${command} 超时，未登记该制品。`)
  if (result.error) throw result.error
  if (result.status !== 0) {
    const diagnostic = result.stderr
      .trim()
      .replace(/https?:\/\/[^\s"]+/g, "[下载地址]")
    throw new Error(diagnostic || `${command} 操作未完成。`)
  }
  return result.stdout
}

export async function fetchOfficialPlugin(id, destination, kind = "plugin") {
  if (
    !["plugin", "backend"].includes(kind) ||
    typeof id !== "string" ||
    !pluginId.test(id) ||
    !isAbsolute(destination || "")
  )
    throw new Error("需要插件 ID 和用于完整产物的绝对目录。")
  const pin = (
    kind === "backend" ? officialPluginBackendPins : officialPluginPins
  )[id]
  const offlineDirectory = process.env.MOON_OFFICIAL_PLUGIN_CACHE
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
      process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN ||
      !(await downloadPublicRelease(pin, staging))
    ) {
      const target = run("gh", [
        "api",
        `repos/${pin.repository}/commits/${pin.tag}`,
        "--jq",
        ".sha",
      ]).trim()
      if (target !== pin.sourceCommit)
        throw new Error("GitHub Release 目标提交和核心版本锁不一致。")
      run("gh", [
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
    const members = run("tar", ["-tf", archive]).split(/\r?\n/).filter(Boolean)
    const types = run("tar", ["-tvf", archive]).split(/\r?\n/).filter(Boolean)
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
    run("tar", ["-xf", archive, "-C", unpacked])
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

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(
    await fetchOfficialPlugin(process.argv[2], process.argv[3], process.argv[4])
  )

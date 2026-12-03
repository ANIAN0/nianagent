import { randomUUID } from "node:crypto"
import { readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

const tag = process.argv[2]
if (!/^catalog-v\d+\.\d+\.\d+$/.test(tag))
  throw new Error("请输入已发布的插件集标签，例如 catalog-v1.0.0。")
const path = join(import.meta.dirname, "../official-plugin-releases.json")
const current = JSON.parse(await readFile(path, "utf8"))
const repository = current.plugins["moon-workbench"].repository
const token =
  process.env.MOON_OFFICIAL_PLUGINS_READ_TOKEN || process.env.GH_TOKEN
const api = "https://api.github.com/repos/" + repository
async function github(path, accept = "application/vnd.github+json") {
  const response = await fetch(api + path, {
    headers: {
      Accept: accept,
      ...(token && { Authorization: "Bearer " + token }),
    },
    signal: AbortSignal.timeout(60000),
  })
  if (!response.ok)
    throw new Error(`读取插件集失败：HTTP ${response.status}（${path}）。`)
  return response.json()
}
const [release, reference] = await Promise.all([
  github("/releases/tags/" + tag),
  github("/commits/" + tag),
])
if (release.draft || release.tag_name !== tag)
  throw new Error("插件集尚未正式发布。")
const assets = new Set(
  release.assets
    .filter((asset) => asset.state === "uploaded")
    .map((asset) => asset.name)
)
const commit = reference.sha
const coordinate = tag + ".json"
const index = release.assets.find(
  (asset) => asset.name === coordinate && asset.state === "uploaded"
)
if (!index) throw new Error("插件集缺少已上传的索引。")
const catalog = await github(
  "/releases/assets/" + index.id,
  "application/octet-stream"
)
const origin = "https://github.com/" + repository
if (
  ![1, 2].includes(catalog.schema) ||
  catalog.tag !== tag ||
  catalog.origin !== origin ||
  catalog.sourceCommit !== commit ||
  !/^[0-9a-f]{40}$/.test(commit)
)
  throw new Error("插件集索引与标签来源不一致。")
const releases = new Map([[tag, { commit, assets, catalog }]])
async function sourceRelease(sourceTag) {
  if (releases.has(sourceTag)) return releases.get(sourceTag)
  if (catalog.schema !== 2 || !/^catalog-v\d+\.\d+\.\d+$/.test(sourceTag))
    throw new Error("无效的制品来源标签。")
  const [source, ref] = await Promise.all([
    github("/releases/tags/" + sourceTag),
    github("/commits/" + sourceTag),
  ])
  const uploaded = source.assets.filter((asset) => asset.state === "uploaded")
  const index = uploaded.find((asset) => asset.name === sourceTag + ".json")
  if (source.draft || source.tag_name !== sourceTag || !index)
    throw new Error("制品的原始发布缺失。")
  const original = await github(
    "/releases/assets/" + index.id,
    "application/octet-stream"
  )
  if (
    original.origin !== origin ||
    original.tag !== sourceTag ||
    original.sourceCommit !== ref.sha
  )
    throw new Error("制品原始索引与标签不一致。")
  const result = {
    commit: ref.sha,
    catalog: original,
    assets: new Set(uploaded.map((asset) => asset.name)),
  }
  releases.set(sourceTag, result)
  return result
}
const next = {}
for (const group of ["plugins", "backends"]) {
  const entries = Object.entries(catalog[group])
  for (const id of Object.keys(current[group])) {
    if (!Object.hasOwn(catalog[group], id))
      throw new Error("插件集缺少已登记的包：" + id)
  }
  next[group] = Object.create(null)
  for (const [id, entry] of entries) {
    const source = await sourceRelease(entry.tag)
    const original = source.catalog[group]?.[id]
    if (
      !/^[a-z][a-z0-9-]{0,63}$/.test(id) ||
      entry.id !== id ||
      !original ||
      ![
        "version",
        "buildId",
        "hostRange",
        "platform",
        "sourceCommit",
        "tag",
        "asset",
        "id",
        "origin",
      ].every((key) => original[key] === entry[key]) ||
      entry.sourceCommit !== source.commit ||
      entry.origin !== origin ||
      !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(entry.version) ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(entry.buildId) ||
      typeof entry.hostRange !== "string" ||
      !["any", "win32-x64"].includes(entry.platform) ||
      !source.assets.delete(entry.asset) ||
      !/^[\w.-]+\.tar\.gz$/.test(entry.asset)
    )
      throw new Error("插件制品坐标无效：" + id)
    const { origin: _origin, ...pin } = entry
    next[group][id] = {
      ...pin,
      repository,
      coordinate: entry.tag + ".json",
      bundled: current[group][id]?.bundled ?? false,
    }
  }
}
const temp = path + "." + randomUUID() + ".tmp"
try {
  await writeFile(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx" })
  await rename(temp, path)
} finally {
  await rm(temp, { force: true })
}

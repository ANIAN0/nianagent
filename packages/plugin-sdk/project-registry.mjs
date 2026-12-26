import { access, constants, mkdir, readFile, realpath, stat } from "node:fs/promises"
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path"
import { randomUUID } from "node:crypto"

const key = (path) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path)

async function optionalJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}

function validate(items) {
  if (
    !Array.isArray(items) ||
    items.some(
      (item) =>
        !item?.id || typeof item.path !== "string" || !isAbsolute(item.path)
    )
  )
    throw new Error("项目登记数据损坏，请核对文件后重试。")
  return items
}

function legacyProjects(state) {
  // v2 moved project registration out of the template library.
  if (state === undefined || (state?.version === 2 && state.customProjects === undefined))
    return []
  return validate(state?.customProjects)
}

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

function sanitizeMetadata(meta) {
  if (!isRecord(meta)) return undefined
  const out = {}
  if (typeof meta.workspaceId === "string" && meta.workspaceId.trim())
    out.workspaceId = meta.workspaceId.trim()
  if (typeof meta.label === "string" && meta.label.trim())
    out.label = meta.label.trim().slice(0, 128)
  if (Array.isArray(meta.tags)) {
    const tags = [
      ...new Set(
        meta.tags
          .filter((tag) => typeof tag === "string" && tag.trim())
          .map((tag) => tag.trim().slice(0, 64))
      ),
    ].slice(0, 32)
    if (tags.length) out.tags = tags
  }
  if (isRecord(meta.plugins)) {
    const plugins = {}
    for (const [pluginId, data] of Object.entries(meta.plugins)) {
      if (typeof pluginId === "string" && pluginId && isRecord(data))
        plugins[pluginId] = { ...data }
    }
    if (Object.keys(plugins).length) out.plugins = plugins
  }
  if (typeof meta.updatedAt === "string" && meta.updatedAt.trim())
    out.updatedAt = meta.updatedAt
  return Object.keys(out).length ? out : undefined
}

function validateWorkspaceMeta(workspaceMeta) {
  if (workspaceMeta === undefined) return {}
  if (!isRecord(workspaceMeta))
    throw new Error("项目工作区元数据格式无效。")
  const clean = {}
  for (const [id, entry] of Object.entries(workspaceMeta)) {
    const normalized = sanitizeMetadata(entry)
    if (normalized) clean[id] = normalized
  }
  return clean
}

async function mergeProjects(
  custom,
  items,
  signal,
  identities = [],
  workspaceMeta = {}
) {
  const rows = new Map()
  const metaMap = validateWorkspaceMeta(workspaceMeta)
  for (const [source, entries] of [
    ["custom", custom],
    ["workspace", items],
  ]) {
    for (const entry of entries) {
      signal?.throwIfAborted()
      let path = entry.path
      let available = false
      try {
        path = await realpath(path)
        available = (await stat(path)).isDirectory()
      } catch {
        /* Keep unavailable registrations. */
      }
      const existing = rows.get(key(path))
      if (existing) {
        if (!existing.sources.includes(source)) existing.sources.push(source)
        existing.aliases.push(entry.id)
        if (!existing.workspaceId && source === "workspace")
          existing.workspaceId = entry.id
        if (!existing.metadata && metaMap[entry.id])
          existing.metadata = metaMap[entry.id]
      } else {
        const id =
          identities.find(
            (row) => row.workspace === entry.id && key(row.path) === key(path)
          )?.id ?? entry.id
        const metadata =
          metaMap[id] ??
          metaMap[entry.id] ??
          sanitizeMetadata(entry.metadata)
        const workspaceId =
          metadata?.workspaceId ??
          (source === "workspace" ? entry.id : entry.workspaceId)
        rows.set(key(path), {
          id,
          name: entry.name || basename(path) || path,
          path,
          sources: [source],
          aliases: id === entry.id ? [id] : [id, entry.id],
          available,
          ...(workspaceId ? { workspaceId } : {}),
          ...(metadata ? { metadata } : {}),
        })
      }
    }
  }
  return [...rows.values()]
}

// Workbench readers must never initialize the host's registry or default workspace.
export async function readRegisteredProjects(
  directory,
  readWorkspaceDocument,
  signal
) {
  if (!directory)
    throw Object.assign(new Error("未连接 Moon 项目登记目录。"), {
      status: 503,
    })
  const projects = await optionalJson(join(directory, "projects.json"))
  const workspaces = await readWorkspaceDocument(
    join(directory, "workspaces.json")
  )
  if (projects !== undefined && projects?.version !== 1)
    throw new Error("无法读取项目登记版本。")
  const legacy =
    projects === undefined
      ? await optionalJson(
          join(directory, "plugins", "agents-md", "state.json")
        )
      : undefined
  if (!projects && !workspaces && !legacy)
    throw Object.assign(new Error("Moon 项目登记尚未初始化。"), { status: 503 })
  return mergeProjects(
    projects ? validate(projects.items) : legacyProjects(legacy),
    validate(workspaces ? workspaces.items : []),
    signal,
    projects?.identities,
    projects?.workspaceMeta
  )
}

export function createProjectRegistry(directory, workspaces, io) {
  if (
    typeof io?.lock !== "function" ||
    typeof io?.replaceJson !== "function" ||
    typeof io?.withAcquiredLock !== "function"
  ) {
    throw new TypeError(
      "createProjectRegistry 需要提供 lock、replaceJson 与 withAcquiredLock。"
    )
  }
  const { lock, replaceJson, withAcquiredLock } = io
  const file = join(directory, "projects.json")
  async function locked(action, signal) {
    await mkdir(directory, { recursive: true })
    const release = await lock(file, {
      realpath: false,
      retries: { retries: 50, minTimeout: 20, maxTimeout: 100 },
    })
    return withAcquiredLock(release, async (committed) => {
      signal?.throwIfAborted()
      let doc = await optionalJson(file)
      if (doc === undefined) {
        const legacy = await optionalJson(
          join(directory, "plugins", "agents-md", "state.json")
        )
        doc = {
          version: 1,
          items: legacyProjects(legacy),
        }
        await replaceJson(file, doc, { signal })
        committed()
      }
      if (doc?.version !== 1) throw new Error("无法读取项目登记版本。")
      validate(doc.items)
      return action(doc, async () => {
        await replaceJson(file, doc, { signal })
        committed()
      })
    })
  }

  async function list(signal) {
    const doc = await locked((doc) => doc, signal)
    const items = (await workspaces.list(signal)).items
    return mergeProjects(
      doc.items,
      items,
      signal,
      doc.identities,
      doc.workspaceMeta
    )
  }

  async function register(path, signal) {
    if (!isAbsolute(path)) throw new Error("请选择绝对目录路径。")
    const canonical = await realpath(path)
    if (!(await stat(canonical)).isDirectory()) throw new Error("请选择目录。")
    await locked(async (doc, save) => {
      for (const item of [
        ...doc.items,
        ...(await workspaces.list(signal)).items,
      ]) {
        const existing = await realpath(item.path).catch(() => item.path)
        if (key(existing) === key(canonical)) return
      }
      doc.items.push({
        id: randomUUID(),
        path: canonical,
        name: basename(canonical) || canonical,
      })
      await save()
    }, signal)
    return canonical
  }

  // Only manual registrations own a path. Workspaces and directory trust
  // remain under the host's control.
  async function relocate(id, newPath, { expectedOldPath } = {}, signal) {
    if (!isAbsolute(newPath)) throw new Error("请选择绝对目录路径。")
    return locked(async (doc, save) => {
      const item = doc.items.find((row) => row.id === id)
      if (!item) throw new Error("只能重新关联手动登记的项目。")
      if (expectedOldPath !== undefined &&
          (!isAbsolute(expectedOldPath) || key(expectedOldPath) !== key(item.path))) {
        throw new Error("项目路径已变化，请刷新后重试。")
      }
      const canonical = await realpath(newPath)
      if (!(await stat(canonical)).isDirectory()) throw new Error("请选择目录。")
      await access(canonical, constants.R_OK | constants.X_OK)
      const oldPath = key(item.path)
      if (oldPath === key(canonical)) return canonical
      for (const other of [...doc.items, ...(await workspaces.list(signal)).items]) {
        if (other === item) continue
        const path = await realpath(other.path).catch(() => other.path)
        if (key(path) === key(canonical))
          throw new Error("目标目录已登记，请选择其他目录。")
      }
      if (item.name === basename(item.path)) item.name = basename(canonical) || canonical
      item.path = canonical
      delete item.workspaceId
      if (isRecord(item.metadata)) delete item.metadata.workspaceId
      if (isRecord(doc.workspaceMeta?.[id])) delete doc.workspaceMeta[id].workspaceId
      if (doc.identities) {
        doc.identities = doc.identities.filter(
          (row) => row.id !== id && key(row.path) !== oldPath && key(row.path) !== key(canonical)
        )
      }
      signal?.throwIfAborted()
      await save()
      return canonical
    }, signal)
  }

  async function unregister(id, signal) {
    await locked(async (doc, save) => {
      const item = doc.items.find((row) => row.id === id)
      if (!item) throw new Error("该手动登记已被移除，请刷新。")
      const path = await realpath(item.path).catch(() => item.path)
      const keep = []
      for (const row of doc.items) {
        if (key(await realpath(row.path).catch(() => row.path)) !== key(path))
          keep.push(row)
      }
      // The workspace survives removal of the manual source. Keep its binding key.
      const workspacesAtPath = await mergeProjects(
        [],
        (await workspaces.list(signal)).items,
        signal
      )
      const workspace = workspacesAtPath.find(
        (row) => key(row.path) === key(path)
      )
      doc.identities = (doc.identities ?? []).filter(
        (row) => key(row.path) !== key(path)
      )
      if (workspace)
        doc.identities.push({ workspace: workspace.id, path, id: item.id })
      doc.items = keep
      await save()
    }, signal)
  }

  async function match(directory, signal) {
    const cwd = key(await realpath(directory))
    let match
    for (const project of await list(signal)) {
      if (!project.available) continue
      const path = key(project.path)
      const child = relative(path, cwd)
      if (child === ".." || child.startsWith(".." + sep) || isAbsolute(child))
        continue
      if (!match || project.path.length > match.path.length) match = project
    }
    return match && { id: match.id, name: match.name }
  }

  async function updateMetadata(id, patch, signal) {
    if (typeof id !== "string" || !id.trim())
      throw new Error("请提供有效的项目或工作区标识。")
    if (!isRecord(patch))
      throw new Error("工作区元数据更新内容必须是对象。")
    if (Object.hasOwn(patch, "workspaceId"))
      throw new Error("工作区关联由 Moon 按实际目录管理。")
    return locked(async (doc, save) => {
      const current = validateWorkspaceMeta(doc.workspaceMeta)
      const prev = current[id] ?? {}
      const mergedPlugins = isRecord(patch.plugins)
        ? { ...(prev.plugins ?? {}), ...patch.plugins }
        : prev.plugins
      const next = sanitizeMetadata({
        ...prev,
        ...patch,
        ...(mergedPlugins ? { plugins: mergedPlugins } : {}),
        updatedAt: new Date().toISOString(),
      })
      if (next) current[id] = next
      else delete current[id]
      doc.workspaceMeta = current
      await save()
      return next ?? {}
    }, signal)
  }

  return { list, register, relocate, unregister, match, updateMetadata }
}

export const MOON_PROJECT_CONFIG_FILE = ".moon-project.json"

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/**
 * Normalize `.moon-project.json` content while preserving unknown extension
 * fields (such as `role`, `maxPermissionMode`, or future metadata).
 */
export function normalizeMoonProjectConfig(raw) {
  const defaults = {
    exists: false,
    version: 1,
    purpose: "",
    inheritGlobal: {
      instructions: true,
      skills: true,
      mcp: false,
    },
  }
  if (raw == null) return defaults
  validateConfig(raw)
  const inherit = isPlainObject(raw.inheritGlobal) ? raw.inheritGlobal : {}
  return {
    ...raw,
    exists: true,
    version:
      Number.isInteger(raw.version) && raw.version >= 1 ? raw.version : 1,
    purpose:
      typeof raw.purpose === "string" ? raw.purpose.trim().slice(0, 500) : "",
    inheritGlobal: {
      ...inherit,
      instructions: inherit.instructions !== false,
      skills: inherit.skills !== false,
      mcp: inherit.mcp === true,
    },
  }
}

function validateConfig(raw) {
  if (!isPlainObject(raw) ||
      (raw.version !== undefined && (!Number.isInteger(raw.version) || raw.version < 1)) ||
      (raw.purpose !== undefined && typeof raw.purpose !== "string") ||
      (raw.inheritGlobal !== undefined && (!isPlainObject(raw.inheritGlobal) ||
        ["instructions", "skills", "mcp"].some((key) =>
          raw.inheritGlobal[key] !== undefined && typeof raw.inheritGlobal[key] !== "boolean"
        )))) {
    throw new TypeError(".moon-project.json 格式无效，请修复后重试。")
  }
}

// Keep this pure projection usable by the browser without importing Node modules.
export function resolveEffectiveProjectContext(config) {
  validateConfig(config)
  if (typeof config.exists !== "boolean") throw new TypeError("项目配置缺少存在状态。")
  const inherit = config.inheritGlobal
  return {
    instructions: !config.exists || inherit?.instructions !== false,
    skills: !config.exists || inherit?.skills !== false,
    mcp: !config.exists || inherit?.mcp === true,
  }
}

/**
 * Read `<projectDir>/.moon-project.json` and return normalized config with
 * unknown extension fields preserved.
 */
export async function readMoonProjectConfig(projectDir) {
  const { join } = process.getBuiltinModule("node:path")
  const file = join(projectDir, MOON_PROJECT_CONFIG_FILE)
  const { readFile } = process.getBuiltinModule("node:fs/promises")
  try {
    const raw = JSON.parse(await readFile(file, "utf8"))
    validateConfig(raw)
    return normalizeMoonProjectConfig(raw)
  } catch (error) {
    if (error?.code === "ENOENT") return normalizeMoonProjectConfig(null)
    throw error
  }
}

/**
 * Read original `<projectDir>/.moon-project.json`, partially merge `purpose`
 * and `inheritGlobal` without discarding existing extension fields (such as
 * `role` or `maxPermissionMode`), and atomically write back.
 */
export async function mergeMoonProjectConfig(projectDir, patch = {}) {
  const { join } = process.getBuiltinModule("node:path")
  const file = join(projectDir, MOON_PROJECT_CONFIG_FILE)
  const { readFile, rename, unlink, writeFile } = process.getBuiltinModule("node:fs/promises")
  const { randomUUID } = process.getBuiltinModule("node:crypto")
  let raw = null
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"))
    validateConfig(parsed)
    raw = parsed
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
  const current = normalizeMoonProjectConfig(raw)
  const defaults = resolveEffectiveProjectContext(current)
  const { exists: _ignoredExists, ...preserved } = raw ?? {}
  const existingInherit = raw?.inheritGlobal ?? {}
  const next = {
    ...preserved,
    version: current.version,
    purpose:
      typeof patch?.purpose === "string"
        ? patch.purpose.trim().slice(0, 500)
        : current.purpose,
    inheritGlobal: {
      ...existingInherit,
      instructions:
        typeof patch?.inheritGlobal?.instructions === "boolean"
          ? patch.inheritGlobal.instructions
          : defaults.instructions,
      skills:
        typeof patch?.inheritGlobal?.skills === "boolean"
          ? patch.inheritGlobal.skills
          : defaults.skills,
      mcp:
        typeof patch?.inheritGlobal?.mcp === "boolean"
          ? patch.inheritGlobal.mcp
          : defaults.mcp,
    },
  }
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8")
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  return normalizeMoonProjectConfig(next)
}

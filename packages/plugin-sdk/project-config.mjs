import { randomUUID } from "node:crypto"
import { readFile, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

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
  if (!isPlainObject(raw)) return defaults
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

/**
 * Read `<projectDir>/.moon-project.json` and return normalized config with
 * unknown extension fields preserved.
 */
export async function readMoonProjectConfig(projectDir) {
  const file = join(projectDir, MOON_PROJECT_CONFIG_FILE)
  try {
    const raw = JSON.parse(await readFile(file, "utf8"))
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
  const file = join(projectDir, MOON_PROJECT_CONFIG_FILE)
  let raw = {}
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"))
    if (isPlainObject(parsed)) raw = parsed
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
  const current = normalizeMoonProjectConfig(raw)
  const { exists: _ignoredExists, ...preserved } = raw
  const existingInherit = isPlainObject(raw.inheritGlobal)
    ? raw.inheritGlobal
    : {}
  const next = {
    ...preserved,
    version:
      Number.isInteger(raw.version) && raw.version >= 1 ? raw.version : 1,
    purpose:
      typeof patch?.purpose === "string"
        ? patch.purpose.trim().slice(0, 500)
        : current.purpose,
    inheritGlobal: {
      ...existingInherit,
      instructions:
        typeof patch?.inheritGlobal?.instructions === "boolean"
          ? patch.inheritGlobal.instructions
          : current.inheritGlobal.instructions,
      skills:
        typeof patch?.inheritGlobal?.skills === "boolean"
          ? patch.inheritGlobal.skills
          : current.inheritGlobal.skills,
      mcp:
        typeof patch?.inheritGlobal?.mcp === "boolean"
          ? patch.inheritGlobal.mcp
          : current.inheritGlobal.mcp,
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

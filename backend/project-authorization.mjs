import {
  readMoonProjectConfig,
  resolveEffectiveProjectContext,
} from "@moon/plugin-sdk/project-config"
import { realpath, stat } from "node:fs/promises"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { requestContext } from "./request-context.mjs"
import { permissionSchemas } from "./permission-contract.mjs"

const modes = permissionSchemas.ConversationPermission.properties.mode.enum
function rank(mode) {
  const index = modes.indexOf(mode)
  if (index < 0) throw new Error("缺少有效的项目权限模式。")
  return index
}

export function intersectPermissionMode({
  requested = "workspace",
  parentMode,
  source,
  projectMaxMode,
  existingSessionMode,
}) {
  if (source !== "local") throw new Error("仅本机可执行跨项目任务。")
  const caps = [rank(requested), rank(parentMode)]
  if (projectMaxMode !== undefined) caps.push(rank(projectMaxMode))
  if (existingSessionMode !== undefined) caps.push(rank(existingSessionMode))
  return modes[Math.min(...caps)]
}

export function canOrchestrate(scope, childSessions) {
  const id = scope?.sessionId
  if (
    typeof id !== "string" ||
    !id.trim() ||
    childSessions.has(id) ||
    Number(scope.orchestrationDepth ?? 0) !== 0
  )
    return false
  if (
    scope.orchestratorRole !== "main" &&
    !process.env.MOON_ORCHESTRATOR_SESSION_IDS?.split(",").some(
      (value) => value.trim() === id
    )
  )
    return false
  try {
    const context = requestContext()
    const owner = scope.clientContext ? scope.clientContext() : context
    return (
      context.source === "local" &&
      owner?.source === "local" &&
      !context.legacyQueue &&
      !owner.legacyQueue
    )
  } catch {
    return false
  }
}

export function requireOrchestrator(scope, childSessions) {
  if (!canOrchestrate(scope, childSessions))
    throw new Error("仅本机授权的主 Bot 会话可使用跨项目工具。")
  return requestContext()
}

export async function projectDirectory(path) {
  if (!path || !isAbsolute(path)) throw new Error("项目需要绝对目录路径。")
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory())
    throw new Error("项目路径不是目录。")
  return canonical
}

export async function assertProjectWorkspace(canonical, workspace) {
  if (
    !workspace?.id ||
    workspace.available === false ||
    (await projectDirectory(workspace.path)) !== canonical
  )
    throw new Error("目标工作区与登记项目目录不一致。")
}

export async function readMoonProjectMeta(cwd) {
  const config = await readMoonProjectConfig(cwd)
  if (config.maxPermissionMode !== undefined) rank(config.maxPermissionMode)
  return {
    role: config.role === "orchestrator" ? "orchestrator" : "project",
    purpose: config.purpose,
    maxPermissionMode: config.maxPermissionMode,
    inheritGlobal: resolveEffectiveProjectContext(config),
  }
}

export async function authorizeProjectExecution(mcp, cwd) {
  const canonical = await projectDirectory(cwd)
  const status = await mcp.verifyProjectMcpTrust(canonical)
  if (!status?.ok)
    throw new Error(status?.reason || "项目 MCP 未通过本机授权检查。")
  return { canonical, ...(await readMoonProjectMeta(canonical)) }
}

export function withinProject(cwd, path, allowRoot = false) {
  if (!path) return false
  const rel = relative(cwd, resolve(cwd, path))
  if (!rel) return allowRoot
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)
}

export function projectInstructions(cwd, instructions, inheritGlobal) {
  return inheritGlobal.instructions
    ? instructions
    : instructions.filter((file) => withinProject(cwd, file.path))
}

import { RESOURCE_REF_VERSION } from "@moon/plugin-sdk/resource-ref"
import {
  materialFromResolvedResource,
  resourceRefFromDelivery,
  resourceRefFromMaterial,
} from "./plugin-resource-resolver.mjs"
import { redactSensitive } from "./redact.mjs"

export const ECOSYSTEM_BRIDGE_NAME = "moon-ecosystem-bridge"
export const ECOSYSTEM_BRIDGE_ORIGIN = `<inline:${ECOSYSTEM_BRIDGE_NAME}>`

export function shouldEnableEcosystemBridge(scope, env = process.env) {
  if (env?.MOON_DISABLE_ECOSYSTEM_BRIDGE === "1") return false
  if (scope?.includeEcosystemBridge === false) return false
  return (
    scope?.includeEcosystemBridge === true ||
    env?.MOON_ENABLE_ECOSYSTEM_BRIDGE === "1"
  )
}

const readPolicy = Object.freeze({
  effect: "read",
  readOnly: true,
  destructive: false,
  idempotent: true,
  source: "Moon 生态桥接",
})
const policies = {
  moon_discover_capabilities: readPolicy,
  moon_resolve_resource: readPolicy,
  moon_dispatch_intent: Object.freeze({
    effect: "write",
    readOnly: false,
    destructive: false,
    idempotent: false,
    source: "Moon 生态桥接",
  }),
}

export function describeBridgeTool(name) {
  return Object.hasOwn(policies, name) ? policies[name] : undefined
}

const object = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const record = { type: "object", additionalProperties: true }
const text = { type: "string", minLength: 1 }
const flag = { type: "boolean" }
const purposes = ["preview", "read", "attach"]
// Pi input hints only. The resolver validates actual references with the SDK.
const refSchema = object(
  {
    version: { type: "integer", enum: [RESOURCE_REF_VERSION] },
    provider: text,
    kind: text,
    id: text,
    revision: text,
    snapshot: record,
  },
  ["version", "provider", "kind", "id"]
)

const maxResultChars = 64 * 1024
function result(payload, isError = false) {
  // Never attach the unredacted object to the persisted tool details.
  const safe = redactSensitive(
    JSON.stringify(payload, (key, value) => {
      if (/^(?:authorization|token|cookie|moonWorkbenchSession)$/i.test(key))
        return "[已脱敏]"
      return typeof value === "string"
        ? redactSensitive(
            value.replace(/(moonWorkbenchSession=)[^&#\s]+/gi, "$1[已脱敏]")
          )
        : value
    })
  )
  const truncated = safe.length > maxResultChars
  const message = truncated
    ? safe.slice(0, maxResultChars) + "\n结果已截断，请缩小查询范围。"
    : safe
  let details = { truncated }
  if (!truncated) {
    try {
      details = JSON.parse(safe)
    } catch {
      // Redaction can remove JSON delimiters. Keep only the safe text in that case.
    }
  }
  return {
    content: [{ type: "text", text: message }],
    details,
    ...(isError ? { isError: true } : {}),
  }
}

export function createPluginAgentBridge({
  sharedToolGateway,
  resourceResolver,
  intentRouter,
}) {
  function discoverCapabilities({
    capability,
    includeInactive = false,
    includeSharedTools = false,
  } = {}) {
    const { defaults, providers } = sharedToolGateway.discoverCapabilities(
      capability,
      { includeInactive }
    )
    return {
      capability: capability ?? null,
      defaults,
      providers: providers.map(
        ({
          pluginId,
          capability,
          priority,
          kinds,
          operations,
          enabled,
          active,
          sharedTools,
        }) => ({
          pluginId,
          capability,
          priority,
          kinds,
          operations,
          enabled,
          active,
          ...(includeSharedTools === true
            ? {
                sharedTools: sharedTools.map(
                  ({ name, description, available, annotations }) => ({
                    name,
                    description,
                    available,
                    annotations,
                  })
                ),
              }
            : {}),
        })
      ),
    }
  }

  async function resolveResource(input = {}, signal) {
    const sources = ["ref", "refs", "material", "delivery"].filter((key) =>
      Object.hasOwn(input, key)
    )
    if (sources.length !== 1)
      throw new TypeError(
        "ref、refs、material 和 delivery 必须且只能指定一项。"
      )
    const purpose = input.purpose === undefined ? "read" : input.purpose
    if (!purposes.includes(purpose))
      throw new TypeError("资源解析仅支持 preview、read 和 attach。")
    const options = {
      purpose,
      ...(input.maxEdge !== undefined ? { maxEdge: input.maxEdge } : {}),
    }
    const project = (item) =>
      input.asMaterial === true || purpose === "attach"
        ? { ...item, material: materialFromResolvedResource(item) }
        : item
    if (sources[0] === "refs") {
      if (
        !Array.isArray(input.refs) ||
        input.refs.length < 1 ||
        input.refs.length > 256
      )
        throw new TypeError("批量解析需要 1 至 256 个资源引用。")
      const items = await resourceResolver.resolveMany(
        input.refs,
        options,
        signal
      )
      return { purpose, items: items.map(project) }
    }
    let ref = input.ref
    if (sources[0] === "material")
      ref = resourceRefFromMaterial(input.material, input.materialProvider)
    if (sources[0] === "delivery") ref = resourceRefFromDelivery(input.delivery)
    return project(await resourceResolver.resolve(ref, options, signal))
  }

  async function dispatchIntent(
    { capability, action, targetPluginId, payload, context } = {},
    signal
  ) {
    if (!capability || !action)
      throw new TypeError("必须指定 capability 和 action。")
    if (action === "openPage")
      throw new TypeError("Agent 桥接不支持打开工作台页面。")
    return intentRouter.dispatch(
      {
        capability,
        action,
        targetPluginId,
        payload,
        context,
        callerId: "host",
      },
      signal
    )
  }

  function piExtension() {
    return {
      name: ECOSYSTEM_BRIDGE_NAME,
      factory(pi) {
        function register(name, label, description, parameters, run) {
          pi.registerTool({
            name,
            label,
            description,
            parameters,
            async execute(_callId, input, signal) {
              try {
                signal?.throwIfAborted()
                const { validatePluginValue } =
                  await import("./plugin-helpers.mjs")
                validatePluginValue(parameters, input)
                signal?.throwIfAborted()
                const value = await run(input, signal)
                signal?.throwIfAborted()
                return result(value, value?.ok === false)
              } catch (error) {
                signal?.throwIfAborted()
                return result(
                  {
                    ok: false,
                    error:
                      error instanceof Error
                        ? error.message
                        : "宿主桥接调用失败。",
                  },
                  true
                )
              }
            },
          })
        }
        register(
          "moon_discover_capabilities",
          "发现 Moon 插件能力",
          "查询宿主插件的能力和默认提供者。仅在 includeSharedTools 为 true 时附带共享工具摘要。",
          object({
            capability: text,
            includeInactive: flag,
            includeSharedTools: flag,
          }),
          discoverCapabilities
        )
        register(
          "moon_resolve_resource",
          "解析 Moon ResourceRef",
          "指定 ref、refs、material 或 delivery 中的一项。默认只读解析，attach 或 asMaterial 可返回附件信息。",
          object({
            ref: refSchema,
            refs: {
              type: "array",
              items: refSchema,
              minItems: 1,
              maxItems: 256,
            },
            material: record,
            materialProvider: text,
            delivery: record,
            purpose: { type: "string", enum: purposes },
            maxEdge: { type: "integer", minimum: 16, maximum: 4096 },
            asMaterial: flag,
          }),
          resolveResource
        )
        register(
          "moon_dispatch_intent",
          "分发 Moon 声明式意图",
          "按 capability 和 action 调用宿主已声明的操作。targetPluginId 仅指定提供者，不支持 openPage。",
          object(
            {
              capability: text,
              action: text,
              targetPluginId: text,
              payload: record,
              context: record,
            },
            ["capability", "action"]
          ),
          dispatchIntent
        )
      },
    }
  }
  return { discoverCapabilities, resolveResource, dispatchIntent, piExtension }
}

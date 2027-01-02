// The host requires a closed object at the root of every operation output.
export const pluginOpenOutput = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["url", "settings"] },
    url: { type: "string", minLength: 1 },
    message: { type: "string" },
  },
  required: ["kind"],
  additionalProperties: false,
  oneOf: [
    { properties: { kind: { const: "url" }, message: false }, required: ["url"] },
    { properties: { kind: { const: "settings" }, url: false } },
  ],
}

// Older plugins may declare extra fields. Only expose navigation data to callers.
export function parsePluginOpenResult(value) {
  if (!value || typeof value !== "object")
    throw new Error("插件未返回有效的打开结果。")
  const record = value
  if (record.kind === "url") {
    if (typeof record.url !== "string" || !record.url)
      throw new Error("插件未返回可打开的本机页面地址。")
    return { kind: "url", url: record.url }
  }
  if (record.kind === "settings") {
    return {
      kind: "settings",
      ...(typeof record.message === "string" && record.message.trim()
        ? { message: record.message.trim() }
        : {}),
    }
  }
  throw new Error("插件返回了不支持的打开结果类型。")
}

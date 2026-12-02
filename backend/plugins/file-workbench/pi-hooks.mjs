export default function fileDeliveryHook(pi) {
  pi.on("tool_result", (event) => {
    if (
      event.isError ||
      !["write", "edit"].includes(event.toolName) ||
      typeof event.input?.path !== "string"
    )
      return
    const tool = pi.getAllTools().find((tool) => tool.name === event.toolName)
    if (tool?.sourceInfo?.source !== "builtin") return
    const path = event.input.path
    return {
      details: {
        ...event.details,
        moonDelivery: {
          kind: "file-change",
          version: 1,
          summary: `${event.toolName === "write" ? "写入" : "修改"}：${path}`,
          payload: JSON.stringify({ path, name: path.split(/[\\/]/).at(-1) }),
        },
      },
    }
  })
}

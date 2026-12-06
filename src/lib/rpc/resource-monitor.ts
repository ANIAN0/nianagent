import { rpcCall } from "./client"

export async function currentResourceMonitor(signal?: AbortSignal) {
  const plugins = await rpcCall("pluginList", {}, signal)
  return plugins.find(
    ({ id, state }) => id === "resource-monitor" && state === "active"
  )
}

export async function callResourceMonitor<T>(
  operation: string,
  input: object
): Promise<T> {
  const plugin = await currentResourceMonitor()
  if (!plugin) throw new Error("请先启用桌面浮窗插件。")
  const { payload } = await rpcCall("pluginCall", {
    id: plugin.id,
    operation,
    payload: JSON.stringify(input),
    generation: plugin.generation,
    webGeneration: plugin.webGeneration,
  })
  return JSON.parse(payload) as T
}

/** Read the live selection only if it indexes the same draft as the store. */
export function stageConversationDraft(
  draft: string,
  selection: {
    value: string
    selectionStart: number
    selectionEnd: number
  } | null
) {
  const text =
    selection?.value === draft &&
    selection.selectionStart !== selection.selectionEnd
      ? draft.slice(selection.selectionStart, selection.selectionEnd)
      : draft
  if (!text.trim()) throw new Error("请先输入草稿。")
  if (text.length > 16_384)
    throw new Error("暂存最多支持 16,384 个字符，请缩小选区。")
  return callResourceMonitor<{ source: "staged" }>("stagedAdd", {
    text,
  })
}

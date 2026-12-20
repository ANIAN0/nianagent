import { randomUUID } from "node:crypto"
let send
const pending = new Map()
const requestListeners = new Set()

export function createTranslationDelivery() {
  const listeners = new Set()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async deliver(request, warm, active) {
      if (!active()) return
      await warm()
      if (!active()) return
      if (!listeners.size) throw new Error("划词翻译执行器未订阅翻译请求。")
      for (const listener of listeners) listener(request)
    },
  }
}

export function connectTranslationHost(write) {
  send = write
}
export function closeTranslationHost() {
  send = undefined
  for (const finish of pending.values()) finish("桌面宿主已退出。")
  requestListeners.clear()
}
export function onTranslationRequest(listener) {
  requestListeners.add(listener)
  return () => requestListeners.delete(listener)
}
export function sendTranslationResult(id, result = {}) {
  if (!send) return
  try {
    send({
      operation: "$translationResult",
      id,
      captureMode: result.captureMode,
      revision: result.revision,
      translated:
        typeof result.translated === "string" ? result.translated : "",
      channel: typeof result.channel === "string" ? result.channel : "",
      langLabel: typeof result.langLabel === "string" ? result.langLabel : "",
      sourceText:
        typeof result.sourceText === "string" ? result.sourceText : "",
      error: typeof result.error === "string" ? result.error : "",
    })
  } catch {
    // ignore closed host channel
  }
}
export function acceptTranslationReply(message) {
  if (message.operation === "$selectionTranslateReply") {
    pending.get(message.id)?.(message.error)
    return true
  }
  if (message.operation === "$translationRequest") {
    if (!requestListeners.size) {
      sendTranslationResult(message.id, {
        error: "划词翻译插件未就绪，请在插件页确认已启用。",
      })
      return true
    }
    const payload = {
      id: message.id,
      ...(typeof message.revision === "string"
        ? { revision: message.revision }
        : {}),
      text: String(message.text ?? ""),
      ...(typeof message.imageBase64 === "string" && message.imageBase64
        ? { imageBase64: message.imageBase64 }
        : {}),
      ...(typeof message.sourceKind === "string" && message.sourceKind
        ? { sourceKind: message.sourceKind }
        : {}),
    }
    for (const listener of requestListeners) {
      try {
        listener(payload)
      } catch (error) {
        sendTranslationResult(message.id, {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return true
  }
  return false
}
export async function setTranslationEnabled(enabled) {
  if (!enabled && (!send || !process.env.MOON_DESKTOP_PID)) return
  if (!send || !process.env.MOON_DESKTOP_PID)
    throw new Error("划词翻译需要 Moon 桌面宿主。")
  const id = randomUUID()
  return await new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(error))
      else resolve()
    }
    const timer = setTimeout(() => finish("桌面快捷键操作超时。"), 10000)
    pending.set(id, finish)
    try {
      send({ operation: "$selectionTranslate", id, enabled })
    } catch {
      finish("桌面宿主连接已关闭。")
    }
  })
}

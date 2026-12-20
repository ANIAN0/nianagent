import { randomUUID } from "node:crypto"

let send
const pending = new Map()
const actionListeners = new Set()

export function connectOverlayHost(write) {
  send = write
}

export function closeOverlayHost() {
  send = undefined
  for (const finish of pending.values()) finish("桌面宿主已退出。")
  actionListeners.clear()
}

export function acceptOverlayMessage(message) {
  if (message.operation === "$petOverlayReply") {
    pending.get(message.id)?.(message.error)
    return true
  }
  if (
    message.operation === "$petOverlayAction" ||
    message.operation === "$petOverlayClipboard" ||
    message.operation === "$petOverlayTyping"
  ) {
    for (const listener of actionListeners) {
      try {
        listener(message)
      } catch {
        // ignore listener failure
      }
    }
    return true
  }
  return false
}

export function onOverlayAction(listener) {
  actionListeners.add(listener)
  return () => actionListeners.delete(listener)
}

export function overlayPanel(action, params = {}) {
  if (
    ![
      "toggle",
      "destroy",
      "main.open",
      "browser.open",
      "approvals.open",
      "hotkeys.enable",
      "hotkeys.disable",
      "bubble.update",
      "bubble.hide",
      "typing.enable",
      "typing.disable",
    ].includes(action)
  )
    throw new Error("未知的桌面浮窗操作。")
  return requestOverlay(
    { action, params },
    action === "destroy" ||
      action === "hotkeys.disable" ||
      action === "bubble.hide" ||
      action === "typing.disable"
  )
}

async function requestOverlay(panel, optional) {
  if (optional && (!send || !process.env.MOON_DESKTOP_PID)) return
  if (!send || !process.env.MOON_DESKTOP_PID)
    throw new Error("桌面浮窗需要 Moon 桌面宿主。")
  const id = randomUUID()
  return await new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(error))
      else resolve()
    }
    const timer = setTimeout(() => finish("桌面浮窗操作超时。"), 10000)
    pending.set(id, finish)
    try {
      send({ operation: "$petOverlay", id, panel })
    } catch {
      finish("桌面宿主连接已关闭。")
    }
  })
}

import { randomUUID } from "node:crypto"

// Worker subscriptions are local to this activation; a cold worker receives the triggering event after warm().
export function createScreenPinDelivery() {
  const listeners = new Set()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async deliver(action, warm, active) {
      if (!active()) return
      await warm()
      if (!active()) return
      if (!listeners.size) throw new Error("截图执行器未订阅热键。")
      for (const listener of listeners) listener(action)
    },
  }
}

let send
const pending = new Map()
const hotkeyListeners = new Set()

export function connectScreenPinHost(write) {
  send = write
}

export function closeScreenPinHost() {
  send = undefined
  for (const finish of pending.values()) finish("桌面宿主已退出。")
  hotkeyListeners.clear()
}

export function acceptScreenPinMessage(message) {
  if (message.operation === "$screenPinHotkeysReply") {
    pending.get(message.id)?.(message.error)
    return true
  }
  if (message.operation === "$screenPinHotkey") {
    for (const listener of hotkeyListeners) {
      try {
        listener(message.action)
      } catch {
        // ignore listener failure
      }
    }
    return true
  }
  return false
}

export function onScreenPinHotkey(listener) {
  hotkeyListeners.add(listener)
  return () => hotkeyListeners.delete(listener)
}

export async function setScreenPinHotkeysEnabled(enabled) {
  if (!enabled && (!send || !process.env.MOON_DESKTOP_PID)) return
  if (!send || !process.env.MOON_DESKTOP_PID)
    throw new Error("截图贴图需要 Moon 桌面宿主。")
  const id = randomUUID()
  return await new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(error))
      else resolve()
    }
    const timer = setTimeout(() => finish("截图快捷键操作超时。"), 10000)
    pending.set(id, finish)
    try {
      send({ operation: "$screenPinHotkeys", id, enabled })
    } catch {
      finish("桌面宿主连接已关闭。")
    }
  })
}

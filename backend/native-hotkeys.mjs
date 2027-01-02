import { randomUUID } from "node:crypto"

// Worker subscriptions are local to this activation; a cold worker receives the triggering event after warm().
export function createDesktopDelivery() {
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
      if (!listeners.size) throw new Error("插件未订阅桌面事件。")
      for (const listener of listeners) listener(action)
    },
  }
}

let send
const pending = new Map()
const hotkeyListeners = new Map()

export function connectHotkeyHost(write) {
  send = write
}

export function closeHotkeyHost() {
  send = undefined
  for (const finish of pending.values()) finish("桌面宿主已退出。")
  hotkeyListeners.clear()
}

export function acceptHotkeyMessage(message) {
  if (message.operation === "$desktopHotkeysReply") {
    pending.get(message.id)?.(message.error)
    return true
  }
  if (message.operation === "$desktopHotkey") {
    hotkeyListeners.get(message.owner)?.(message.id)
    return true
  }
  return false
}

export async function configureHotkeys(entry, enabled, deliver) {
  const owner = entry.id + ":" + entry.generation
  const declarations = entry.manifest.contributions.hotkeys
  const shortcuts = enabled
    ? declarations.map(({ id, title, default: binding, input }) => ({
        id,
        label: title,
        default: binding,
        input,
        owner,
        group: entry.manifest.name,
      }))
    : []
  if (enabled) {
    const actions = new Map(
      declarations.map((item) => [item.id, item.operation])
    )
    hotkeyListeners.set(owner, (id) => deliver(actions.get(id)))
  } else {
    hotkeyListeners.delete(owner)
  }
  if (!enabled && (!send || !process.env.MOON_DESKTOP_PID)) return
  if (!send || !process.env.MOON_DESKTOP_PID)
    throw new Error("全局快捷键需要 Moon 桌面宿主。")
  const id = randomUUID()
  return await new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(error))
      else resolve()
    }
    const timer = setTimeout(() => finish("全局快捷键操作超时。"), 10000)
    pending.set(id, finish)
    try {
      send({ operation: "$desktopHotkeys", id, owner, shortcuts, enabled })
    } catch {
      finish("桌面宿主连接已关闭。")
    }
  })
}

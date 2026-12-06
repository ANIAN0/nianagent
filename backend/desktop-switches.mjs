// Native switches live in the desktop process. Serialize transitions across all workers.
const switches = new Map()
let workerSequence = 0

export function createSwitchOwner(plugin, generation) {
  return {
    plugin,
    generation,
    sequence: ++workerSequence,
    switches: new Map(),
    exited: false,
  }
}

export function setWorkerSwitch(key, owner, enabled, apply) {
  let slot = switches.get(key)
  if (!slot) {
    if (!enabled) return Promise.resolve()
    slot = { owner: undefined, latest: new Map(), pending: Promise.resolve() }
    switches.set(key, slot)
  }
  const change = slot.pending.then(async () => {
    if (!enabled && slot.owner !== owner) return
    if (
      enabled &&
      (owner.exited || owner.sequence < (slot.latest.get(owner.plugin) ?? 0))
    )
      throw new Error("桌面开关所属进程已被替换。")
    if (enabled && slot.owner && slot.owner.plugin !== owner.plugin)
      throw new Error("桌面开关正由另一插件使用。")
    if (enabled) {
      slot.owner = owner
      slot.latest.set(owner.plugin, owner.sequence)
    }
    await apply(enabled)
    if (!enabled) slot.owner = undefined
  })
  slot.pending = change.catch(() => {})
  return change
}

// Start releasing immediately on disable, even while a UI worker is still closing.
export async function enablePluginSwitch(key, owner, apply, scope) {
  let releasing
  const release = () => {
    owner.exited = true
    releasing ??= setWorkerSwitch(key, owner, false, apply).catch((error) => {
      releasing = undefined
      throw error
    })
    return releasing
  }
  scope.guard()
  scope.signal.addEventListener(
    "abort",
    () => {
      void release().catch(() => {})
    },
    { once: true }
  )
  scope.onDispose(release)
  await setWorkerSwitch(key, owner, true, apply)
}

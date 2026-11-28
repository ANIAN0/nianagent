export async function settle(actions, message) {
  const results = await Promise.allSettled(
    actions.map((action) => Promise.resolve().then(action))
  )
  const errors = results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason)
  if (errors.length)
    throw new AggregateError(errors, message, { cause: errors[0] })
}

export async function bounded(
  promise,
  limit = 15000,
  message = "插件资源释放超时，请重启Moon。"
) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), limit)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function createPluginScope() {
  let phase = "active"
  const lifetime = new AbortController()
  const timers = new Set()
  const hooks = { quiesce: new Set(), resume: new Set(), dispose: new Set() }
  function register(set, fn) {
    if (scope.isClosed()) throw new Error("插件正在关闭。")
    set.add(fn)
    return () => set.delete(fn)
  }
  function timer(fn, ms, repeat) {
    scope.guard()
    const id = (repeat ? setInterval : setTimeout)(() => {
      if (!repeat) timers.delete(cancel)
      if (phase === "active") fn()
    }, ms)
    function cancel() {
      clearTimeout(id)
      timers.delete(cancel)
    }
    timers.add(cancel)
    return cancel
  }
  const scope = {
    get phase() {
      return phase
    },
    signal: lifetime.signal,
    isFrozen: () => ["freezing", "frozen", "resuming"].includes(phase),
    isClosed: () => ["closing", "closed"].includes(phase),
    guard(label = "操作") {
      if (phase !== "active")
        throw new Error(label + "不可用，插件状态为 " + phase)
    },
    onQuiesce: (fn) => register(hooks.quiesce, fn),
    onResume: (fn) => register(hooks.resume, fn),
    onDispose: (fn) => register(hooks.dispose, fn),
    setInterval: (fn, ms) => timer(fn, ms, true),
    setTimeout: (fn, ms) => timer(fn, ms, false),
  }
  return {
    scope,
    transition(next) {
      phase = next
      if (next === "closing") {
        lifetime.abort()
        for (const cancel of timers) cancel()
      }
    },
    run: (name) => settle([...hooks[name]], "插件生命周期回调失败。"),
  }
}

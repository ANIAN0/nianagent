import { rpcCall } from "@/lib/rpc/client"
export async function callPlugin<T>(
  id: string,
  operation: string,
  input: object,
  sessionId?: string,
  signal?: AbortSignal,
  generation?: number,
  webGeneration?: number
): Promise<T> {
  const response = await rpcCall(
    "pluginCall",
    {
      id,
      operation,
      payload: JSON.stringify(input),
      ...(sessionId ? { sessionId } : {}),
      ...(generation !== undefined ? { generation } : {}),
      ...(webGeneration !== undefined ? { webGeneration } : {}),
    },
    signal
  )
  return JSON.parse(response.payload) as T
}
export type PluginHostEvent = {
  type: "plugin-event"
  pluginId: string
  event: string
  payload?: unknown
}
export function isPluginEvent(value: unknown): value is PluginHostEvent {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    value.type === "plugin-event"
  )
}

const subscriptions = new Map<string, Set<(payload: unknown) => void>>()

export function publishPluginEvent({
  pluginId,
  event,
  payload,
}: PluginHostEvent) {
  for (const listener of subscriptions.get(JSON.stringify([pluginId, event])) ??
    [])
    listener(payload)
}

export function subscribePluginEvent(
  pluginId: string,
  event: string,
  listener: (payload: unknown) => void
) {
  const key = JSON.stringify([pluginId, event])
  const listeners = subscriptions.get(key) ?? new Set()
  subscriptions.set(key, listeners)
  const subscribed = (payload: unknown) => listener(payload)
  listeners.add(subscribed)
  return () => {
    listeners.delete(subscribed)
    if (!listeners.size && subscriptions.get(key) === listeners)
      subscriptions.delete(key)
  }
}

const invalidationListeners = new Set<() => void>()

export function invalidateRemotePluginState() {
  invalidationListeners.forEach((listener) => listener())
}

export function subscribeRemotePluginState(listener: () => void) {
  invalidationListeners.add(listener)
  return () => invalidationListeners.delete(listener)
}

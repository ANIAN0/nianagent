import { useEffect, useState } from "react"
import type {
  RpcRequests,
  RpcResults,
  ScheduleReceipt,
} from "@/contracts/rpc.generated"
import {
  feedbackFromError,
  type FeedbackDescription,
} from "@/lib/operation-issue"
import { rpcCall, RpcTransportError } from "@/lib/rpc/client"
import { profileLocalStorage } from "@/lib/rpc/profile-storage"

const favoritesKey = "moon.tasks.favorites.v1"
export function readFavorites(): string[] {
  try {
    const ids: unknown = JSON.parse(
      profileLocalStorage.getItem(favoritesKey) ?? "[]"
    )
    if (Array.isArray(ids))
      return ids
        .filter(
          (id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
        )
        .slice(0, 512)
  } catch {
    /* Preferences are optional. */
  }
  return []
}

export function useFavorites() {
  const [favorites, setFavorites] = useState(readFavorites)
  function toggle(id: string) {
    const next = favorites.includes(id)
      ? favorites.filter((v) => v !== id)
      : [id, ...favorites].slice(0, 512)
    setFavorites(next)
    try {
      profileLocalStorage.setItem(favoritesKey, JSON.stringify(next))
    } catch {
      /* In memory only. */
    }
  }
  return { favorites, toggle }
}

type WriteOperation = ScheduleReceipt["operation"]
export type Write = {
  [Operation in WriteOperation]: {
    operation: Operation
    input: RpcRequests[Operation]
  }
}[WriteOperation]
type WriteResult = RpcResults[WriteOperation]
type Attempt = { write: Write; timestamp: number; receiptOnly?: boolean }
const attemptKey = "moon.schedules.write.v1"
export const retryWindow = 29 * 24 * 60 * 60 * 1000
export const unknownIssue: FeedbackDescription = {
  code: "result_unknown",
  severity: "warning",
  recovery: "check",
  message: "原请求的结果尚待核对。",
}
const writeOperations: WriteOperation[] = [
  "scheduleCreate",
  "scheduleUpdate",
  "scheduleSetPaused",
  "scheduleRunNow",
  "scheduleRemove",
  "scheduleCancel",
  "scheduleAcknowledge",
]
let localAttempt: Attempt | null = null
let writing = false
const listeners = new Set<() => void>()
function syncWrites() {
  for (const update of listeners) update()
}

function restoreAttempt() {
  if (localAttempt) return localAttempt
  try {
    const attempt: Attempt = JSON.parse(
      profileLocalStorage.getItem(attemptKey) ?? "null"
    )
    if (
      attempt &&
      writeOperations.includes(attempt.write?.operation) &&
      typeof attempt.write.input?.requestId === "string" &&
      Number.isFinite(attempt.timestamp)
    )
      return { ...attempt, receiptOnly: true }
  } catch {
    /* The host remains authoritative for original requests. */
  }
  return null
}

function keepAttempt(attempt: Attempt | null) {
  localAttempt = attempt
  try {
    if (attempt)
      profileLocalStorage.setItem(
        attemptKey,
        JSON.stringify({
          timestamp: attempt.timestamp,
          write: {
            operation: attempt.write.operation,
            input: {
              requestId: attempt.write.input.requestId,
              ...("id" in attempt.write.input && {
                id: attempt.write.input.id,
              }),
            },
          },
        })
      )
    else profileLocalStorage.removeItem(attemptKey)
  } catch {
    /* The in-memory copy remains available. */
  }
}

export function useScheduleWrite(
  onSuccess: (write: Write, value: WriteResult) => void,
  onChange: () => void
) {
  const [attempt, setAttempt] = useState(restoreAttempt)
  const [pending, setPending] = useState(writing)
  const [issue, setIssue] = useState<FeedbackDescription | undefined>(() =>
    restoreAttempt() ? unknownIssue : undefined
  )
  useEffect(() => {
    const sync = () => {
      const current = restoreAttempt()
      setAttempt(current)
      if (!current) setIssue((old) => (old === unknownIssue ? undefined : old))
      setPending(writing)
      if (writing) setIssue(undefined)
    }
    listeners.add(sync)
    sync()
    return () => {
      listeners.delete(sync)
    }
  }, [])

  function remember(next: Attempt | null) {
    keepAttempt(next)
    syncWrites()
    setAttempt(next)
  }

  async function send(next: Attempt) {
    if (writing) return
    writing = true
    syncWrites()
    setPending(true)
    setIssue(undefined)
    remember(next)
    try {
      const value = await rpcCall(next.write.operation, next.write.input)
      remember(null)
      onSuccess(next.write, value)
    } catch (error) {
      if (
        !(error instanceof RpcTransportError) &&
        feedbackFromError(error).code !== "result_unknown"
      )
        remember(null)
      setIssue(feedbackFromError(error))
    } finally {
      writing = false
      syncWrites()
      setPending(false)
      onChange()
    }
  }

  async function check() {
    if (!attempt || writing) return
    writing = true
    syncWrites()
    setPending(true)
    try {
      const { operation, input } = attempt.write
      const receipt = await rpcCall("scheduleReceiptRead", {
        operation,
        requestId: input.requestId,
      })
      if (receipt.state === "unknown") {
        setIssue(unknownIssue)
      } else {
        remember(null)
        if (receipt.state === "committed") {
          setIssue(undefined)
          onSuccess(attempt.write, receipt.result)
        } else setIssue(feedbackFromError({ issue: receipt.issue }))
      }
    } catch (error) {
      setIssue(feedbackFromError(error, "未能读取原操作，请稍后再核对。"))
    } finally {
      writing = false
      syncWrites()
      setPending(false)
      onChange()
    }
  }

  return {
    pending,
    attempt,
    issue,
    check,
    clearIssue: () => {
      if (!attempt) setIssue(undefined)
    },
    forgetExpired: () => {
      remember(null)
      setIssue(undefined)
    },
    retryOriginal: () => {
      if (!attempt || attempt.receiptOnly) return
      const age = Date.now() - attempt.timestamp
      if (age >= 0 && age < retryWindow) void send(attempt)
    },
    submit: (write: Write) => {
      if (!attempt && !restoreAttempt())
        void send({ write, timestamp: Date.now() })
    },
  }
}

export function useScheduleRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  version: number
) {
  const [state, setState] = useState<{
    read: typeof read
    value?: T
    issue?: FeedbackDescription
  }>()
  useEffect(() => {
    const controller = new AbortController()
    let busy = false
    async function refresh() {
      if (busy || controller.signal.aborted) return
      busy = true
      try {
        const value = await read(controller.signal)
        if (!controller.signal.aborted) setState({ read, value })
      } catch (error) {
        if (!controller.signal.aborted)
          setState((previous) => ({
            read,
            value: previous?.read === read ? previous.value : undefined,
            issue: feedbackFromError(error, "无法读取定时任务，请稍后重试。"),
          }))
      } finally {
        busy = false
      }
    }
    const foreground = () => {
      if (document.visibilityState === "visible") void refresh()
    }
    const timer = window.setInterval(foreground, 4000)
    document.addEventListener("visibilitychange", foreground)
    void refresh()
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", foreground)
    }
  }, [read, version])
  return state?.read === read ? state : undefined
}

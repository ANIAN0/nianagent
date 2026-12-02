import { useEffect, useRef, useState } from "react"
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

type WriteOperation = ScheduleReceipt["operation"]
export type Write = {
  [Operation in WriteOperation]: {
    operation: Operation
    input: RpcRequests[Operation]
  }
}[WriteOperation]
type WriteResult = RpcResults[WriteOperation]
type Attempt = { write: Write; timestamp: number }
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
]
let localAttempt: Attempt | null = null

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
      return attempt
  } catch {
    /* The host remains authoritative for original requests. */
  }
  return null
}

function keepAttempt(attempt: Attempt | null) {
  localAttempt = attempt
  try {
    if (attempt)
      profileLocalStorage.setItem(attemptKey, JSON.stringify(attempt))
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
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState<FeedbackDescription | undefined>(() =>
    restoreAttempt() ? unknownIssue : undefined
  )
  const busy = useRef(false)

  function remember(next: Attempt | null) {
    keepAttempt(next)
    setAttempt(next)
  }

  async function send(next: Attempt) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setIssue(undefined)
    remember(next)
    try {
      const value = await rpcCall(next.write.operation, next.write.input)
      remember(null)
      onSuccess(next.write, value)
    } catch (error) {
      if (!(error instanceof RpcTransportError)) remember(null)
      setIssue(feedbackFromError(error))
    } finally {
      busy.current = false
      setPending(false)
      onChange()
    }
  }

  async function check() {
    if (!attempt || busy.current) return
    busy.current = true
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
      busy.current = false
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
      if (!attempt) return
      const age = Date.now() - attempt.timestamp
      if (age >= 0 && age < retryWindow) void send(attempt)
    },
    submit: (write: Write) => {
      if (!attempt) void send({ write, timestamp: Date.now() })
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

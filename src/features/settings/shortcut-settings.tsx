import { useEffect, useRef, useState } from "react"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"

type Shortcut = {
  id: string
  label: string
  group: string
  binding?: string | null
  defaultBinding?: string | null
  active: boolean
  issue?: string | null
}

const errorText = (error: unknown, fallback = "无法更新快捷键，请重试。") =>
  typeof error === "string" && error ? error : fallback

function chord(event: KeyboardEvent) {
  const modifiers = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Win",
  ].filter(Boolean)
  const functionKey = /^F(?:[1-9]|1[013-9]|2[0-4])$/.test(event.code)
  const letter = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code)
  const named: Record<string, string> = {
    Space: "Space",
    Enter: "Enter",
    Tab: "Tab",
    Backspace: "Backspace",
    Delete: "Delete",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
  }
  const key = functionKey
    ? event.code
    : (letter?.[1] ?? letter?.[2] ?? named[event.code])
  if (key && (functionKey || modifiers.length))
    return [...modifiers, key].join("+")
}

export function ShortcutSettings() {
  const supported = isTauri() && navigator.platform.startsWith("Win")
  const [rows, setRows] = useState<Shortcut[]>()
  const [recording, setRecording] = useState<string>()
  const [pending, setPending] = useState(false)
  const [listIssue, setListIssue] = useState("")
  const [issue, setIssue] = useState<{ id: string; message: string }>()
  const mounted = useRef(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    mounted.current = true
    if (supported) {
      void invoke<Shortcut[]>("hotkeys_list")
        .then((value) => {
          if (mounted.current) {
            setRows(value)
            setListIssue("")
          }
        })
        .catch((error) => {
          if (mounted.current) {
            setListIssue(errorText(error, "无法读取快捷键，请重试。"))
          }
        })
    }
    return () => {
      mounted.current = false
    }
  }, [supported, reload])

  useEffect(() => {
    if (!recording) return

    const finish = (message = "") => {
      setIssue(message ? { id: recording, message } : undefined)
      setRecording(undefined)
      setReload((value) => value + 1)
    }
    const onBlur = () => finish()
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat) return
      if (event.key === "Escape") {
        finish()
        return
      }
      const binding = chord(event)
      if (!binding) {
        if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return
        setIssue({
          id: recording,
          message: /^(Key[A-Z]|Digit[0-9])$/.test(event.code)
            ? "字母和数字需搭配 Ctrl、Alt、Shift 或 Win。"
            : "不支持此按键，请换一个组合键。",
        })
        return
      }
      window.removeEventListener("keydown", onKey, true)
      setRecording(undefined)
      void save(recording, binding, false)
    }
    const expiry = window.setTimeout(() => finish("录制已超时。"), 11_000)
    window.addEventListener("keydown", onKey, true)
    window.addEventListener("blur", onBlur)
    return () => {
      window.clearTimeout(expiry)
      window.removeEventListener("keydown", onKey, true)
      window.removeEventListener("blur", onBlur)
      void invoke("hotkeys_record", { enabled: false }).catch(() => {})
    }
  }, [recording])

  async function start(id: string) {
    setIssue(undefined)
    setPending(true)
    try {
      await invoke("hotkeys_record", { enabled: true })
      if (mounted.current) setRecording(id)
      else await invoke("hotkeys_record", { enabled: false })
    } catch (error) {
      if (mounted.current) setIssue({ id, message: errorText(error) })
    } finally {
      if (mounted.current) setPending(false)
    }
  }

  async function save(id: string, binding: string | null, reset: boolean) {
    setIssue(undefined)
    setPending(true)
    try {
      setRows(await invoke<Shortcut[]>("hotkeys_set", { id, binding, reset }))
    } catch (error) {
      setIssue({ id, message: errorText(error) })
      setReload((value) => value + 1)
    } finally {
      setPending(false)
    }
  }

  const grouped = new Map<string, Shortcut[]>()
  for (const row of rows ?? [])
    grouped.set(row.group, [...(grouped.get(row.group) ?? []), row])

  return (
    <div className="settings-page">
      <div className="settings-page-inner">
        <header>
          <h2>全局快捷键</h2>
          {rows?.some((row) => row.issue) && (
            <Button
              variant="outline"
              size="sm"
              disabled={pending || !!recording}
              onClick={() => setReload((n) => n + 1)}
            >
              重新注册
            </Button>
          )}
        </header>

        {!supported && <p>全局快捷键在 Moon Windows 桌面版可用。</p>}
        {listIssue && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>{listIssue}</span>
              <Button
                className="w-fit"
                size="sm"
                variant="outline"
                disabled={pending || !!recording}
                onClick={() => {
                  setListIssue("")
                  setReload((value) => value + 1)
                }}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {supported && !rows && !listIssue && (
          <p role="status" className="flex items-center gap-2">
            <Spinner aria-hidden="true" />
            正在读取快捷键…
          </p>
        )}
        {rows?.length === 0 && (
          <Empty className="rounded-lg border border-border">
            <EmptyHeader>
              <EmptyTitle>暂无可配置的全局快捷键</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}

        {grouped.size > 0 && (
          <div className="grid min-w-0 gap-4">
            {[...grouped].map(([group, shortcuts]) => (
              <Card key={group}>
                <CardHeader>
                  <CardTitle>{group}</CardTitle>
                </CardHeader>
                <CardContent className="divide-y divide-border border-t border-border">
                  {shortcuts.map((row) => {
                    const isRecording = recording === row.id
                    const actionIssue =
                      issue?.id === row.id ? issue.message : undefined
                    const rowError = actionIssue ?? row.issue

                    return (
                      <div key={row.id} className="settings-shortcut-row">
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="text-sm font-medium wrap-anywhere">
                            {row.label}
                          </div>
                          {!row.active && (
                            <div className="text-xs text-muted-foreground">
                              启用对应插件后生效
                            </div>
                          )}
                          {isRecording && (
                            <div
                              role="status"
                              className="text-xs text-muted-foreground"
                            >
                              按下新的组合键，Esc 取消。
                            </div>
                          )}
                          {rowError && (
                            <div
                              role={actionIssue ? "alert" : "status"}
                              className="text-xs wrap-anywhere text-destructive"
                            >
                              {rowError}
                            </div>
                          )}
                        </div>
                        <div className="settings-shortcut-controls">
                          <div className="settings-shortcut-binding">
                            {row.binding ? (
                              <Kbd className="h-auto min-h-5 max-w-full wrap-anywhere">
                                {row.binding.replaceAll("+", " + ")}
                              </Kbd>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                未设置
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              className="min-w-18"
                              disabled={
                                pending || (!!recording && !isRecording)
                              }
                              aria-label={`${isRecording ? "取消录制" : "录制"}${row.label}快捷键`}
                              onClick={() => {
                                if (!isRecording) return void start(row.id)
                                setIssue(undefined)
                                setRecording(undefined)
                              }}
                            >
                              {isRecording ? "取消录制" : "录制"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={pending || !!recording || !row.binding}
                              aria-label={`清除${row.label}快捷键`}
                              onClick={() => void save(row.id, null, false)}
                            >
                              清除
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={pending || !!recording}
                              aria-label={`恢复${row.label}默认快捷键`}
                              onClick={() => void save(row.id, null, true)}
                            >
                              恢复默认
                            </Button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

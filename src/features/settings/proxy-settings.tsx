import { useEffect, useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { notifyToast } from "@/components/ui/notification-toast"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import type { ProxyMode, ProxyPreferences } from "@/contracts/desktop.generated"
import { desktopCall, DesktopCommandError } from "./desktop-service"

const modeLabels: Record<ProxyMode, string> = {
  system: "跟随系统",
  direct: "直接连接",
  manual: "手动设置",
}

function message(error: unknown, fallback: string) {
  return error instanceof DesktopCommandError ? error.message : fallback
}

export function ProxySettings() {
  const [saved, setSaved] = useState<ProxyPreferences>()
  const [draft, setDraft] = useState<ProxyPreferences>()
  const [loadError, setLoadError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void desktopCall("proxy_get_preferences", undefined).then(
      (settings) => {
        if (cancelled) return
        setSaved(settings)
        setDraft(settings)
        setLoadError("")
      },
      (error: unknown) => {
        if (!cancelled) setLoadError(message(error, "无法读取应用代理设置。"))
      }
    )
    return () => {
      cancelled = true
    }
  }, [attempt])

  async function save() {
    if (!draft || saving) return
    setSaving(true)
    try {
      const settings = await desktopCall("proxy_set_preferences", draft)
      setSaved(settings)
      setDraft(settings)
      notifyToast("代理设置已保存，重启 Moon 后生效。", { tone: "success" })
    } catch (error) {
      notifyToast(message(error, "代理设置未能保存。"), { tone: "error" })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>网络代理</CardTitle>
      </CardHeader>
      <CardContent>
        {draft ? (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <FieldGroup className="flex-row flex-wrap items-end gap-3">
              <Field className="w-auto">
                <FieldLabel htmlFor="app-proxy-mode">代理模式</FieldLabel>
                <Select<ProxyMode>
                  value={draft.mode}
                  disabled={saving}
                  onValueChange={(mode) => setDraft({ ...draft, mode })}
                >
                  <SelectTrigger id="app-proxy-mode" className="min-w-32">
                    <SelectValue>{modeLabels[draft.mode]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="system">跟随系统</SelectItem>
                      <SelectItem value="direct">直接连接</SelectItem>
                      <SelectItem value="manual">手动设置</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              {draft.mode === "manual" && (
                <Field className="min-w-48 flex-1">
                  <FieldLabel htmlFor="app-proxy-url">HTTP 代理地址</FieldLabel>
                  <Input
                    id="app-proxy-url"
                    type="url"
                    value={draft.url}
                    onChange={(event) =>
                      setDraft({ ...draft, url: event.target.value })
                    }
                    placeholder="http://127.0.0.1:7890"
                    disabled={saving}
                    required
                  />
                </Field>
              )}
              <Button
                type="submit"
                disabled={
                  saving ||
                  (draft.mode === "manual" && !draft.url.trim()) ||
                  (draft.mode === saved?.mode &&
                    (draft.mode !== "manual" || draft.url.trim() === saved.url))
                }
              >
                {saving && <Spinner data-icon="inline-start" />}
                保存
              </Button>
            </FieldGroup>
            <p className="text-xs text-muted-foreground">
              {draft.mode === "system" &&
                "插件联网优先使用代理环境变量，其次使用 Windows 静态代理。仅配置 PAC 或自动检测的网络请选手动设置。"}
              保存后重启 Moon 生效。
            </p>
          </form>
        ) : loadError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>{loadError}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setLoadError("")
                  setAttempt((value) => value + 1)
                }}
              >
                重试
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            正在读取代理设置…
          </p>
        )}
      </CardContent>
    </Card>
  )
}

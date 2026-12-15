import { useState } from "react"
import type { MaintenancePhase } from "@/contracts/desktop.generated"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useDesktopService, useDesktopView } from "./desktop-service"
import { DesktopFeedback, desktopIssue } from "./settings-feedback"
import type { DesktopIssue } from "@/contracts/desktop.generated"
const labels: Record<MaintenancePhase, string> = {
  idle: "",
  preparing: "正在预检维护条件…",
  flushing: "正在保存草稿和恢复记录…",
  closing: "正在结束运行服务…",
  waitingForExit: "正在等待程序与浏览器数据释放…",
  copying: "正在复制数据…",
  validating: "正在验证数据…",
  committing: "正在启用新目录…",
  handedOff: "已交接维护，请等待 moon 重启",
  succeeded: "维护已完成",
  failed: "维护未完成",
  unknown: "维护结果待核对",
}
export function MaintenanceStatus() {
  const service = useDesktopService()
  const { snapshot } = useDesktopView()
  const [issue, setIssue] = useState<DesktopIssue | null>(null)
  const [busy, setBusy] = useState(false)
  const state = snapshot?.maintenance
  if (!state || state.kind !== "migration" || state.phase === "idle")
    return null
  const restart =
    state.shutdownStarted && ["failed", "unknown"].includes(state.phase)
  const migrating = !["handedOff", "succeeded", "failed", "unknown"].includes(
    state.phase
  )
  return (
    <aside
      className="shrink-0 border-b bg-muted/40 px-4 py-3"
      aria-label="桌面维护状态"
    >
      <Alert className="flex flex-col gap-2">
        <AlertTitle className="flex items-center gap-2" role="status">
          {migrating && <Spinner />}
          <span>
            数据迁移 · {labels[state.phase]}
            {state.totalFiles > 0
              ? ` ${state.completedFiles}/${state.totalFiles}`
              : ""}
          </span>
        </AlertTitle>
        {(state.writesFrozen || state.issue || issue || restart) && (
          <AlertDescription className="flex flex-col gap-2">
            {state.writesFrozen && (
              <p className="text-muted-foreground">
                维护期间暂停新变更，现有内容和原请求身份保留。
              </p>
            )}
            {state.issue && (
              <DesktopFeedback
                issue={state.issue}
                onRefresh={() => void service.refresh()}
              />
            )}
            {issue && <DesktopFeedback issue={issue} />}
            {restart && (
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true)
                    void service
                      .call("desktop_restart", undefined)
                      .catch((error) => {
                        setIssue(desktopIssue(error))
                        setBusy(false)
                      })
                  }}
                >
                  {busy && <Spinner data-icon="inline-start" />}
                  {busy ? "正在重启…" : "重启并恢复"}
                </Button>
              </div>
            )}
          </AlertDescription>
        )}
      </Alert>
    </aside>
  )
}

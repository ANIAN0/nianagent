import {
  DesktopServiceProvider,
  useDesktopLifecycle,
} from "@/features/settings/desktop-service"
import { useEffect } from "react"
import { isTauri } from "@tauri-apps/api/core"
import { observeMonitorRequests } from "@/features/plugins/resource-monitor"
import App from "./App"
import { ComposerToaster } from "@/components/composer/composer-notification"

/** BootApp完成服务/profile/模块确认后才挂载此业务入口。 */
export default function AppEntry() {
  const desktop = useDesktopLifecycle()
  useEffect(() => {
    if (isTauri()) return observeMonitorRequests()
  }, [])
  return (
    <>
      <DesktopServiceProvider value={desktop}>
        <App />
      </DesktopServiceProvider>
      <ComposerToaster />
    </>
  )
}

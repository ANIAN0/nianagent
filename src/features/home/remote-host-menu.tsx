import { useSyncExternalStore } from "react"
import { ChevronUp, LogOut, Monitor, Moon, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useTheme } from "@/components/theme-provider"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  getRemoteHostStatus,
  requestRemoteSwitch,
  subscribeRemoteHost,
} from "@/lib/rpc/remote-transport"

export function RemoteHostMenu({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = useTheme()
  const host = useSyncExternalStore(
    subscribeRemoteHost,
    getRemoteHostStatus,
    getRemoteHostStatus
  )
  const connected = host?.connected ?? false
  const hostLabel = host ? host.serverShort : "远程主机"

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            className={
              compact
                ? "relative size-9 rounded-xl p-0"
                : "h-10 w-full justify-start gap-2.5 rounded-xl px-2.5"
            }
            aria-label="远程主机与外观"
          >
            <span
              aria-hidden
              className={cn(
                compact
                  ? "absolute top-1.5 right-1.5 size-1.5 rounded-full"
                  : "size-2 shrink-0 rounded-full",
                connected ? "bg-status-success" : "bg-status-warning"
              )}
            />
            {compact ? (
              <Monitor className="shrink-0 text-muted-foreground" />
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate text-left text-[13px] font-medium">
                  {hostLabel}
                </span>
                <ChevronUp className="shrink-0 text-muted-foreground" />
              </>
            )}
          </Button>
        }
      />
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-60 rounded-xl p-1.5"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
            <span className="text-xs font-medium text-foreground">
              {connected ? "已连接本机 Moon" : "连接已中断"}
            </span>
            {host && (
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {host.gatewayHost} · {host.serverShort}
              </span>
            )}
            {host?.deviceId && (
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                设备 {host.deviceId.slice(0, 12)}…
              </span>
            )}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) =>
            setTheme(value as "light" | "dark" | "system")
          }
        >
          <DropdownMenuLabel>主题</DropdownMenuLabel>
          {(
            [
              ["light", "浅色", Sun],
              ["dark", "深色", Moon],
              ["system", "跟随系统", Monitor],
            ] as const
          ).map(([value, label, Icon]) => (
            <DropdownMenuRadioItem
              className="h-9 gap-2 px-2"
              key={value}
              value={value}
            >
              <Icon />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            className="h-9 gap-2 px-2"
            onSelect={requestRemoteSwitch}
          >
            <LogOut />
            切换或断开主机
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

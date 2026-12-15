import { useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "cn"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { feedbackFromError } from "@/lib/operation-issue"
import { notifyToast } from "@/components/ui/notification-toast"
import { rpcCall } from "@/lib/rpc/client"
import type { PluginDescriptor } from "@/contracts/rpc.generated"
import {
  PluginBuildForm,
  pluginBuildInput,
  type PluginBuildManagement,
} from "./plugin-build-controls"
import { PluginBuildEntrypoints } from "./plugin-build-entrypoints"
import { PluginWorkbenchLink } from "./plugin-workbench-link"
import { PluginStatusTag } from "./plugin-manager-ui"
import {
  applyPlugin,
  getPluginDescriptor,
  refreshPlugins,
  runPluginAction,
  usePluginStore,
} from "./plugin-store"

const builds: PluginBuildManagement = {
  repositories: (action, directory) =>
    rpcCall("pluginDevelopmentRepositories", { action, directory }),
  catalog: (directory) => rpcCall("pluginDevelopmentCatalog", { directory }),
  pick: () => rpcCall("pluginPickBuildDirectory", {}),
  change: (input) =>
    runPluginAction(input.id, "build", async () => {
      const plugin = await rpcCall("pluginChangeBuild", input)
      await applyPlugin(plugin)
      return plugin
    }),
  install: async (directory) => {
    const plugin = await rpcCall("pluginInstallBuild", { directory })
    await applyPlugin(plugin)
    return plugin
  },
}

export function uninstallPluginBuild(plugin: PluginDescriptor) {
  return builds.change(
    pluginBuildInput(getPluginDescriptor(plugin.id) ?? plugin, "uninstall")
  )
}

function CollapsibleCard({
  title,
  defaultOpen = false,
  children,
}: {
  title: string
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card className="gap-0 py-0">
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="h-auto w-full justify-between rounded-none px-5 py-3.5 text-left text-sm leading-5 font-semibold text-foreground hover:bg-muted/35"
            />
          }
        >
          <span>{title}</span>
          <ChevronDown
            data-icon="inline-end"
            className={cn(
              "text-muted-foreground transition-transform duration-150",
              open && "rotate-180"
            )}
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Separator />
          <CardContent className="px-5 py-4">{children}</CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}

function pluginOptionLabel(plugin: PluginDescriptor) {
  return `${plugin.name}${plugin.development && !plugin.safeMode ? "（开发覆盖）" : ""}`
}

export function PluginDeveloper({ plugins }: { plugins: PluginDescriptor[] }) {
  const [selected, setSelected] = useState<string>()
  const pendingByPluginId = usePluginStore((state) => state.pendingByPluginId)
  const defaultPlugin =
    plugins.find((item) => item.development && !item.safeMode) ??
    plugins.find((item) => item.development || item.savedDevelopment) ??
    plugins[0]
  const plugin = plugins.find(({ id }) => id === selected) ?? defaultPlugin
  const busy = !!(plugin && pendingByPluginId[plugin.id])
  const selection = (next: PluginDescriptor) => {
    setSelected(next.id)
    notifyToast(`${next.name}已应用`, { tone: "success" })
  }
  const change = async (action: Parameters<typeof pluginBuildInput>[1]) => {
    if (!plugin) return
    try {
      await builds.change(pluginBuildInput(plugin, action))
    } catch (failure) {
      const feedback = feedbackFromError(failure)
      notifyToast("构建操作未完成", {
        tone: "error",
        actions: feedback.message,
      })
      if (feedback.recovery === "reload") void refreshPlugins()
    }
  }
  const buildMessages = plugin
    ? [...new Set([plugin.buildError, plugin.waitingBuild].filter(Boolean))]
    : []

  return (
    <div className="grid gap-4">
      <CollapsibleCard title="关联本地开发目录">
        <PluginBuildForm
          mode="develop"
          service={builds}
          plugins={plugins}
          onApplied={selection}
        />
      </CollapsibleCard>

      <CollapsibleCard title="安装本机产物">
        <PluginBuildForm
          mode="install"
          service={builds}
          plugins={plugins}
          onApplied={selection}
        />
      </CollapsibleCard>

      {plugins.length > 0 && (
        <section className="grid gap-4 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm leading-5 font-semibold text-foreground">
              构建与调试
            </h2>
            <Select
              value={plugin?.id ?? null}
              onValueChange={(id) => {
                setSelected(id ?? undefined)
              }}
            >
              <SelectTrigger aria-label="选择要调试的插件" className="min-w-44">
                <SelectValue placeholder="选择插件">
                  {plugin ? pluginOptionLabel(plugin) : undefined}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {plugins.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {pluginOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          {plugin && (
            <>
              <dl className="grid grid-cols-[80px_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-sm leading-5 [&_dt]:text-muted-foreground">
                <dt>当前运行</dt>
                <dd className="flex flex-wrap items-center gap-2">
                  {plugin.development && !plugin.safeMode ? (
                    <PluginStatusTag tone="dev" label="开发覆盖" />
                  ) : plugin.installedBuildId ? (
                    <span className="text-foreground">已安装正式版</span>
                  ) : (
                    <span className="text-muted-foreground">
                      未使用开发覆盖
                    </span>
                  )}
                  {plugin.safeMode && plugin.development && (
                    <PluginStatusTag
                      tone="warning"
                      label="安全模式已跳过开发覆盖"
                    />
                  )}
                </dd>
                {plugin.buildId && (
                  <>
                    <dt>构建 ID</dt>
                    <dd className="font-mono text-xs break-all text-muted-foreground">
                      {plugin.buildId}
                    </dd>
                  </>
                )}
                {(plugin.development || plugin.savedDevelopment) && (
                  <>
                    <dt>开发目录</dt>
                    <dd className="font-mono text-xs break-all text-muted-foreground">
                      {plugin.development || plugin.savedDevelopment}
                    </dd>
                  </>
                )}
              </dl>

              {(plugin.development ||
                plugin.savedDevelopment ||
                plugin.previousBuildId ||
                plugin.candidateBuildId) && (
                <div className="flex flex-wrap gap-2">
                  {plugin.development && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy || plugin.safeMode}
                        onClick={() => void change("reload")}
                      >
                        重载开发目录
                      </Button>
                      {plugin.installedBuildId && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => void change("market")}
                        >
                          切换到正式版
                        </Button>
                      )}
                    </>
                  )}
                  {!plugin.development && plugin.savedDevelopment && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy || plugin.safeMode}
                      onClick={() => void change("develop")}
                    >
                      切换到开发覆盖
                    </Button>
                  )}
                  {(plugin.development || plugin.savedDevelopment) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void change("detach")}
                    >
                      解绑开发目录
                    </Button>
                  )}
                  {!plugin.development && plugin.previousBuildId && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void change("rollback")}
                    >
                      回退上一构建
                    </Button>
                  )}
                  {plugin.candidateBuildId && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void change("cancel")}
                    >
                      取消候选更新
                    </Button>
                  )}
                </div>
              )}

              {buildMessages.length > 0 && (
                <Alert variant="destructive">
                  <AlertTitle>构建诊断</AlertTitle>
                  <AlertDescription className="flex flex-col gap-1 break-words whitespace-pre-wrap">
                    {buildMessages.map((message) => (
                      <div key={message}>{message}</div>
                    ))}
                  </AlertDescription>
                </Alert>
              )}

              <PluginBuildEntrypoints key={plugin.id} plugin={plugin} />
            </>
          )}
        </section>
      )}

      <PluginWorkbenchLink />
    </div>
  )
}

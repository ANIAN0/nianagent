import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"

const groups = [
  {
    title: "核心宿主",
    root: "backend/",
    files: [
      ["rpc.mjs", "Moon 本机服务入口"],
      ["pi-sdk.mjs", "加载 Pi SDK"],
      ["pi-session-adapter.mjs", "创建 Agent 会话与通用内置钩子"],
      ["plugin-host.mjs", "装载外部插件、管理通用能力与生命周期"],
      ["core-logs.mjs", "运行日志与诊断查询（内化核心）"],
      ["mcp-gateway.mjs", "对外 MCP 共享网关（内化核心）"],
      ["remote-access/", "已授权的远程访问通道（内化核心）"],
    ],
  },
  {
    title: "官方插件",
    root: "nianagent-plugins/",
    files: [
      ["plugins/", "各插件独立预构建前端（@moon/plugin-sdk）"],
      ["packages/plugin-apps/", "独立按需后台与桌面实用插件（含工作台胶水层）"],
      ["apps/workbench/", "笔记 / Skill / 会话共享 Next.js 工作台"],
    ],
  },
] as const

export function ArchitectureSettings() {
  return (
    <div className="settings-page">
      <div className="settings-page-inner">
        <header>
          <h2>应用解耦设计</h2>
          <p>
            主仓只保留干净核心与通用宿主协议，全部插件与工作台均在独立插件仓库维护与按需安装。
          </p>
        </header>
        <Card>
          <CardHeader>
            <CardTitle className="font-mono text-sm font-semibold">
              Moon /
            </CardTitle>
          </CardHeader>
          <Separator />
          <CardContent>
            <figure aria-label="按职责分组的项目文件树">
              {groups.map(({ title, root, files }) => (
                <div
                  key={root}
                  className="grid grid-cols-[4em_12px_minmax(0,1fr)] items-center gap-x-2 border-t py-4 text-sm last:pb-0"
                >
                  <h3>{title}</h3>
                  <svg
                    aria-hidden="true"
                    className="h-full min-h-0 w-3 text-muted-foreground"
                    viewBox="0 0 12 100"
                    preserveAspectRatio="none"
                  >
                    <path
                      d="M11 1 Q7 1 7 6 V44 Q7 50 1 50 Q7 50 7 56 V94 Q7 99 11 99"
                      fill="none"
                      stroke="currentColor"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  <div className="min-w-0">
                    <code className="font-semibold [overflow-wrap:anywhere]">
                      {root}
                    </code>
                    <ul>
                      {files.map(([file, purpose], index) => (
                        <li key={file} className="flex gap-1 py-0.5">
                          <span
                            aria-hidden="true"
                            className="font-mono text-muted-foreground"
                          >
                            {index === files.length - 1 ? "└─" : "├─"}
                          </span>
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                            <code className="[overflow-wrap:anywhere]">
                              {file}
                            </code>
                            <span className="text-xs text-muted-foreground">
                              {purpose}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ))}
            </figure>
          </CardContent>
        </Card>
        <section className="settings-panel">
          <h3>哪些部分可以单独运行？</h3>
          <dl className="settings-facts">
            <dt>只运行核心</dt>
            <dd>
              主仓不再内嵌任何业务插件或工作台源码；Moon 的 Node 服务可直接加载
              Pi SDK、运行日志、MCP 共享网关与远程访问，桌面界面在 src/，由
              src-tauri/ 启动本机服务。
            </dd>
            <dt>同时运行</dt>
            <dd>
              从插件市场或本地开发目录安装对应工作台插件与共享工作台后，核心按通用
              <code>workbenchModule</code> 协议监管共享 Next.js
              服务，笔记、Skill 与会话共用同一进程实例。
            </dd>
            <dt>单独运行工作台</dt>
            <dd>
              在插件仓库（<code>nianagent-plugins</code>）可用{" "}
              <code>pnpm --filter @moon/workbench dev</code>{" "}
              单独启动共享工作台开发服务，并在工作台插件详情中关联本机开发地址。
            </dd>
          </dl>
        </section>
      </div>
    </div>
  )
}

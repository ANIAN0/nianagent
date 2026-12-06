const conventionAnchors = [
  { id: "core-capabilities", label: "约定一 · 核心能力清单" },
  { id: "runtime-iron-laws", label: "约定二 · 运行时与性能铁律" },
  { id: "architecture-boundaries", label: "约定三 · 核心与插件分层边界" },
] as const

const capabilityGroups = [
  {
    title: "运行托管与诊断",
    capabilities: [
      [
        "生命周期管理",
        "后端启用时可取得当前配置和实例代次，登记定时器、暂停、恢复与释放回调。核心在维护和停用时通知对应实例，并清理托管的定时器。",
      ],
      [
        "后台任务",
        "后端可以提交带标识的任务，报告进度、查询状态或请求取消。核心管理任务状态和取消信号；具体工作及其取消收尾由任务实现。",
      ],
      [
        "子进程托管",
        "需要执行本机程序时，后端可提交一次性命令或登记受管进程。核心跟踪执行结果，按约定处理超时、停止与空闲回收；不得借子进程常驻替代原生钩子。",
      ],
      [
        "按需进程热启动与保活",
        "独立后台默认按需拉起；声明 appStartup: 'eager' 的桌面常驻插件可在启用时立即启动并申请保活，在监听结束或停用时释放。核心结合保活请求、活动任务和空闲超时决定何时回收进程。",
      ],
      [
        "日志与运行诊断",
        "运行日志（core-logs.mjs）已内化为核心基础服务，统一记录活动、诊断与传输终态，并在「设置 → 运行日志」直接查看，不再依赖插件系统。",
      ],
    ],
  },
  {
    title: "数据与文件",
    capabilities: [
      [
        "专属数据与配置",
        "后端可以在分配的数据目录内读写 JSON，核心为写入加锁并原子替换文件。进程内入口还支持按版本更新。页面可读写自己的配置与页面状态。",
      ],
      [
        "凭据管理",
        "后端可按组保存、读取、迁移或清除凭据，也可取得脱敏显示值。核心处理凭据组的存取；显示或传输哪些业务字段由调用方决定。",
      ],
      [
        "工作区与项目",
        "获授权的入口可以列出工作区、请求用户选择目录，或查询、登记和移除项目。独立后端可调用的工作区操作限于已授予的选目录方法。",
      ],
      [
        "会话材料与桌面文件",
        "按授权选取、准备或上传会话材料，以及查询上传是否已被采用。具有文件入口的页面可读取会话产物；桌面端还可选择编辑器、打开或导出文件。",
      ],
    ],
  },
  {
    title: "界面与桌面交互",
    capabilities: [
      [
        "页面与资源",
        "页面入口可使用共享界面组件、挂载位置、消息提示和本包资源。核心提供呈现环境，页面负责展示内容。本地客户端还可请求打开回环 HTTP 页面。",
      ],
      [
        "原生桌面交互",
        "全局快捷键、托盘、桌面浮窗与划词监听等原生能力统一由 Rust 核心承接生命周期，外部插件通过声明通用 desktopCapabilities（translation / screenPin / petOverlay）与事件订阅接收动作；停用时彻底销毁对应窗口与监听。",
      ],
    ],
  },
  {
    title: "调用、事件与服务连接",
    capabilities: [
      [
        "操作调用与事件",
        "页面可调用本插件声明的后端操作并订阅事件。核心按实例和代次路由请求、传递取消信号并转发事件；后端实现操作并返回结果。",
      ],
      [
        "本机服务连接",
        "声明 workbenchModule 的独立插件可通过通用进程代理取得共享工作台连接与启停操作；核心负责进程监管与空闲回收，工作台插件与 Next.js 服务负责各自业务与数据。",
      ],
      [
        "身份与请求转发",
        "远程访问（backend/remote-access/）已内化为核心网关服务，并在「设置 → 远程访问」管理设备信任与网页入口；经认证的远端请求由核心统一注入上下文并校验准入清单。",
      ],
    ],
  },
  {
    title: "Agent 插件与工具",
    capabilities: [
      [
        "Agent 工具与插件",
        "外部插件通过清单声明 piTools、sessionHooks（如 session_shutdown 回调）或 Pi 原生插件入口向会话注册工具，不再在核心硬编码特定插件钩子；内置文件写入/修改交付由核心会话适配器统一标注。",
      ],
      [
        "共享工具与 MCP",
        "对外 MCP 共享网关（backend/mcp-gateway.mjs）已内化为核心服务，在「设置 → 对外 MCP 共享」管理授权工具与凭据；各插件只需在 piTools 中声明 shareable 即可被安全暴露。",
      ],
    ],
  },
] as const

const runtimeIronLaws = [
  [
    "铁律一 · 启动零阻塞",
    "建窗前不扫描 WebView 缓存等大目录；普通启动不做全域存储预检、不等待业务模块全量导入（仅在存在待确认维护记录时做严格校验）。窗口可见与首页可输入优先就绪，后台监听、计划任务与插件激活延后异步恢复。",
  ],
  [
    "铁律二 · OS 常驻收归 Rust",
    "绝不使用 PowerShell、Node 或独立 WebView 常驻来监听全局快捷键、剪贴板或系统事件。全局热键与轻量原生监听收归 Rust 核心（设计预算 < 2 MiB），仅在用户触发动作时按需唤起界面或工具。",
  ],
  [
    "铁律三 · Node 单共享与空闲休眠",
    "保留唯一一个懒加载的共享 Node 核心承载 Pi 与轻量 JS 插件，禁止“一插件一 Node 进程”造成的 V8 内存叠加；无活跃会话、无后台监听与到期任务时允许空闲休眠释放内存（P3 目标，由 Rust 持有唤醒时间戳）。",
  ],
  [
    "铁律四 · 插件分级与强制回收",
    "所有插件按资源重量分级准入，共享宿主内各插件实例须能独立停用与释放资源。重型服务与多窗口 WebView 默认不随启动拉起，关闭页面后须真销毁或超时自动停服回收。",
  ],
] as const

const runtimeLayers = [
  [
    "Layer 1 · Rust 核心壳",
    "常驻（设计预算 30–50 MiB）。负责窗口生命周期、单实例、数据锁、自动更新、全部 OS 级常驻钩子（托盘、全局热键、原生弹窗），以及子进程看门狗与空闲回收。",
  ],
  [
    "Layer 2 · 唯一共享 Node 运行时",
    "单 V8 共享宿主，按领域懒加载。承载 Pi Agent 会话与全部轻量 JS 插件，避免双语言状态脑裂与多进程内存爆炸；彻底空闲时按 P3 规划休眠。",
  ],
  [
    "Layer 3 · 重型隔离服务",
    "仅限真正重型或独立服务进程（Next.js 工作台、外部 CLI/MCP、scrcpy 等）。严格按需启动，关闭后按超时策略自动停服回收。",
  ],
] as const

const pluginClasses = [
  [
    "A 类 · 原生钩子型（外部插件）",
    "全局热键与系统监听进 Rust（设计预算 < 2 MiB），插件以 on-demand-process + eager 接入通用 desktopCapabilities，禁用 PowerShell/.NET 常驻。例：screen-pin、selection-translate。",
  ],
  [
    "B 类 · 轻量按需进程型（外部插件）",
    "全部从插件仓库独立构建并按需拉起，空闲自动回收，不进入主仓。例：example-note、board、file-workbench、git-repos、project-manager、agents-md、memos、filebrowser、keydex。",
  ],
  [
    "C 类 · 重型隔离服务型（外部插件）",
    "独立进程运行，默认不随开机自启；打开时拉起，关闭页面且无活跃调用后按空闲策略自动停服回收（注：日志、对外 MCP 网关与远程访问已内化为核心基础服务，不再归类为插件）。例：notes/session/skill-workbench、android-control、desktop-control、opencli。",
  ],
  [
    "D 类 · 多窗口 WebView 型",
    "独立渲染进程（经验参考约 100–120 MiB/窗）。未启用绝不预创建；停用或关闭时必须彻底销毁 WebView（非隐藏），立即释放进程。例：pet-overlay 桌宠浮窗。",
  ],
] as const

export function ProjectConventionsSettings() {
  return (
    <div className="settings-page">
      <div className="settings-page-inner">
        <header className="space-y-3">
          <div>
            <h2>项目约定</h2>
            <p>
              按独立约定沉淀核心与插件共同遵守的工程底线；新增项目级规范时按条目追加。
            </p>
          </div>
          <nav aria-label="项目约定目录" className="flex flex-wrap gap-2">
            {conventionAnchors.map(({ id, label }) => (
              <a
                key={id}
                href={`#${id}`}
                className="rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {label}
              </a>
            ))}
          </nav>
        </header>

        <section
          id="core-capabilities"
          aria-labelledby="core-capabilities-heading"
          className="settings-panel"
        >
          <header>
            <h3 id="core-capabilities-heading">约定一 · 核心能力清单</h3>
            <p>
              开发可插拔功能时，以下能力由核心统一提供。每项说明列出了可用入口和核心负责的部分。
            </p>
          </header>
          <div className="space-y-6">
            {capabilityGroups.map(({ title, capabilities }) => (
              <section key={title}>
                <h4 className="mb-2 text-sm font-semibold">{title}</h4>
                <dl className="divide-y border-y">
                  {capabilities.map(([name, description]) => (
                    <div
                      key={name}
                      className="grid min-w-0 gap-1 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4"
                    >
                      <dt className="text-sm font-medium">{name}</dt>
                      <dd className="text-sm leading-relaxed text-muted-foreground">
                        {description}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </section>

        <section
          id="runtime-iron-laws"
          aria-labelledby="runtime-iron-laws-heading"
          className="settings-panel"
        >
          <header>
            <h3 id="runtime-iron-laws-heading">约定二 · 运行时与性能铁律</h3>
            <p>
              面向低内存机器的硬性资源红线：核心极简、默认零重型后台常驻、重资源按需生灭。
            </p>
          </header>
          <dl className="divide-y border-y">
            {runtimeIronLaws.map(([name, description]) => (
              <div
                key={name}
                className="grid min-w-0 gap-1 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4"
              >
                <dt className="text-sm font-medium">{name}</dt>
                <dd className="text-sm leading-relaxed text-muted-foreground">
                  {description}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section
          id="architecture-boundaries"
          aria-labelledby="architecture-boundaries-heading"
          className="settings-panel"
        >
          <header>
            <h3 id="architecture-boundaries-heading">
              约定三 · 核心与插件分层边界
            </h3>
            <p>
              明确三层运行架构职责与插件四类资源分级，新功能与插件须先归类再接入。
            </p>
          </header>
          <div className="space-y-6">
            <section>
              <h4 className="mb-2 text-sm font-semibold">三层运行架构</h4>
              <dl className="divide-y border-y">
                {runtimeLayers.map(([name, description]) => (
                  <div
                    key={name}
                    className="grid min-w-0 gap-1 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4"
                  >
                    <dt className="text-sm font-medium">{name}</dt>
                    <dd className="text-sm leading-relaxed text-muted-foreground">
                      {description}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
            <section>
              <h4 className="mb-2 text-sm font-semibold">
                插件四类分级与资源约束
              </h4>
              <dl className="divide-y border-y">
                {pluginClasses.map(([name, description]) => (
                  <div
                    key={name}
                    className="grid min-w-0 gap-1 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4"
                  >
                    <dt className="text-sm font-medium">{name}</dt>
                    <dd className="text-sm leading-relaxed text-muted-foreground">
                      {description}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        </section>
      </div>
    </div>
  )
}

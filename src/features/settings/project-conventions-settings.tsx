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
        "按需进程保活",
        "独立服务确需持续监听时可以申请保活，并在监听结束时释放。核心结合保活请求、活动任务和空闲超时决定何时回收进程。",
      ],
      [
        "日志与运行诊断",
        "后端按入口记录活动或写入诊断事件。具备诊断读取权限的入口可查询操作记录、读取状态及进程和任务快照。",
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
        "全局快捷键、托盘、桌面浮窗与划词监听等原生能力统一由 Rust 核心承接生命周期，指定入口按授权启停、接收动作并读取摘要；停用时彻底销毁对应窗口与监听。",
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
        "已接入的工作台模块可取得对应模块的操作入口；指定桌面入口可取得经过核验的会话页面地址。核心负责连接与空闲回收，模块负责自己的业务与数据。",
      ],
      [
        "身份与请求转发",
        "远程接入入口可注册请求身份解析器。宿主对特定入口开放操作转发、数据根、会话身份或工作目录查询；这些权限取决于来源、加载方式和具体方法。",
      ],
    ],
  },
  {
    title: "Agent 扩展与工具",
    capabilities: [
      [
        "Agent 工具与扩展",
        "启用的执行扩展可注册工具、事件、命令和模型提供方，也可将已声明的后端操作作为工具。核心把工具调用关联到会话、调用身份和当前实例。",
      ],
      [
        "共享工具与 MCP",
        "获授权的服务可以列举、调用或订阅共享工具。项目管理入口还可维护 MCP 定义、执行验证、处理信任与清理记录。核心分别授权工具调用和配置变更。",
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
    "A 类 · 原生钩子型",
    "全局热键与系统监听进 Rust（设计预算 < 2 MiB），交互 UI 按需唤起，禁用 PowerShell/.NET 常驻。例：screen-pin、selection-translate。",
  ],
  [
    "B 类 · 轻量共享型",
    "留在唯一共享 Node 核心内按需加载，不新开 OS 进程，启动时不预加载，停用时须独立释放定时器与监听。例：file-workbench、git-repos、project-manager、agents-md、memos、filebrowser、keydex、logs。",
  ],
  [
    "C 类 · 重型隔离服务型",
    "独立进程运行，默认不随开机自启；打开时拉起，关闭页面且无活跃调用后按空闲策略（目标 5–10 分钟）自动停服回收（显式钉选的后台守护除外）。例：notes/session/skill-workbench、remote-access、mcp-service、android-control、desktop-control、opencli。",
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
          <nav
            aria-label="项目约定目录"
            className="flex flex-wrap gap-2"
          >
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

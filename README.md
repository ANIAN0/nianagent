# Moon

本地 agent 应用，使用 React、Vite 和 Tauri。桌面端和 Next.js 工作台的共享交互控件使用 UI SDK，沿用项目的 shadcn/ui 样式。工作区、模型与会话配置保存于本机；对话和工具执行由 Pi SDK 提供。

## 运行

开发使用 Node.js 24.16.0、pnpm 11.24.0，以及 Rust 和 Tauri 的平台依赖。Windows 发行包自带 Node 运行时，使用者无需另行安装 Node。

```powershell
pnpm install --frozen-lockfile
node --run desktop:dev
```

`node --run desktop:dev` 使用项目本地的 Tauri 和 Vite，同一条命令启动开发页面和本机服务，省去两层 pnpm 常驻进程。原入口 `pnpm tauri dev` 仍可使用。浏览器可访问终端显示的地址，并复用运行中的桌面宿主；单独运行 `pnpm dev` 只启动页面。

核心仓库采用“干净核心 + 启动后在线安装”模式：日志、对外 MCP 共享和远程访问作为核心内置能力维护在设置与后端中，桌面开发启动与正式打包不联网拉取业务插件。应用启动后可在「插件 → 插件市场」按需安装或更新官方插件。

开发插件时，在「插件」中开启「开发者模式」，进入「开发者 → 添加仓库」，选择可信的仓库或插件子目录。关联插件后，Moon 按需构建，也可以手动选择「重新构建」。开发工作台时，在插件仓库运行 `pnpm --filter @moon/workbench dev` 独立启动，在「开发者 → 工作台开发服务」连接该实例。笔记（`/notes`）、Skill（`/skills`）和会话工作台共用同一个共享工作台服务。

## 使用

- 添加工作区，在模型设置中配置可用连接，选择模型与思考等级后发送消息。
- 会话配置可选择工具和项目指令范围；MCP与Pi扩展在设置中管理，应用插件与导入扩展在一级“插件”视图管理。来源登记、安装、启用和实际业务连接分别显示，npm/Git来源需要明确安装。
- “插件”统一管理已安装的官方与外部插件（如文件工作栏、工作台、OpenCLI 等，按需在插件市场安装并独立启停）。列表选择插件后，在详情编辑配置、查看影响范围或打开独立页面；来源导入按需打开，切换插件保留未保存的配置草稿。远程访问、对外 MCP 共享和诊断日志在设置中独立管理。
- 「MOON 工作台」是本机的共享审阅空间：按项目和逻辑目录管理 Markdown、JSON Canvas 白板及 Agent 已准备好的 HTML/UI 产物。Agent 先导入产物再发布不可变版本；用户划选文字或点击白板对象、界面元素评论，也可在工作台中直接编辑白板，Agent 通过 MCP/Pi 读取固定版本、原文与意见后发布下一版。页面支持版本比较、历史意见、解决/重开、归档/恢复和「复制引用」交接。
- 文件插件通过会话右侧标签浏览目录与预览文件，明确交付文件和变更摘要位于所属轮次末尾。文件工作栏只读预览当前文件，保留同一会话中文件标签和阅读位置。手动编辑通过本机系统关联程序或已选择的外部编辑器完成；网页不直接保存文件。Git现状包含整个仓库的外部修改，会话操作页只展示原工具已确认成功的操作差异。
- 文件路径引用由Agent按需读取当前文件；源码、Markdown和PDF选区保留实际所选文字与位置，进入普通输入、发送和队列。原图片和工具patch沿原历史保留，不建立整文件历史版本库。
- OpenCLI使用官方全局 `@jackwener/opencli` 包和已有Chrome/Edge中的官方Browser Bridge。系统需有可用的Node.js/npm；插件页检测实际安装目录与版本，并提供安装、升级、卸载、启动和停止。全局后台与浏览器连接分别显示；升级、卸载、停止会影响其他OpenCLI使用者，卸载保留用户配置。已有后台启动时复用，版本不一致或连接失效须主动处理。
- 远程访问由 Moon 核心管理。本机 Moon 需保持在线，公网访问需要可达的 HTTPS/WSS 入口。在 EveWork 扫码或打开连接链接发起配对，在 Moon「设置 → 远程访问 → 设备信任」核对设备标识并确认信任后，设备才能操作。链接可重复使用，仅交给可信设备。可单独移除设备，重置连接会使旧链接和全部设备信任失效。
- 运行中可停止、排队后续消息；结果未知时使用原操作核对入口，保留原稿与下一稿。
- 文本、文件路径和图片通过材料准备后交付。已有会话正文由 Pi 的本地 JSONL 历史保存。
- 模型请求和工具可能访问外部服务或修改工作区；连接检查可能产生模型费用。

Windows 安装时请选择用户目录之外、当前用户可写的位置，例如 `D:\Apps\Moon`。应用数据默认位于安装目录的 `data/`，包含会话、连接配置、材料、WebView 状态、日志和临时文件。开发模式使用项目内已忽略的 `.dev/moon/data/`；也可通过 `MOON_DATA_DIR` 指定开发数据根。

设置中的“数据与存储”可以查看或迁移数据目录。迁移会先保存并关闭相关资源，复制验证后启用新目录，保留旧副本；目标应是新的空目录。密钥、MCP 环境与请求头可能包含敏感信息，请将数据目录保留在当前用户的私人环境中。外部工作区文件和第三方程序自有数据仍由其各自管理。普通浏览器的用户配置由浏览器管理。

“关于与更新”从 GitHub 稳定 Release 检查版本，下载后校验发布签名，再由用户选择安装并重启。默认在后台检查并下载。安装包验签并保存到本地后，设置菜单会显示红点。重新打开应用时可离线恢复已下载的更新，并选择“重启并更新”。首次引入更新能力需手动安装新版本一次；开发模式不能安装正式更新。更新、重装和卸载均保留应用数据及外置数据目录。

## 开发资料与检查

Windows 上可对正在运行的 Moon 执行 `./scripts/measure-memory.ps1 -RootProcessId <PID>`。正式版选择安装目录的主 `app.exe`，开发版选择本次 `node --run desktop:dev` 的启动进程。脚本默认取三次私有工作集并列出子进程。对照时保持页面、窗口数和空闲时间一致。数据目录的 `logs/moon-rust.jsonl` 和 `logs/moon-node.jsonl` 使用同一启动 traceId 记录创建子进程、Node 进入入口、RPC 就绪和宿主握手耗时。这些阶段使用各进程的单调时钟，部分时段重叠。

- 开发 Moon 应用和插件前，在「设置 → 应用开发规范」查看相关[正反示例](src/features/settings/design-guidelines-data.ts)。接口见 [插件 SDK](packages/plugin-sdk) 和 [宿主契约](backend/plugin-contract.mjs)。

共享服务通过 `services.workbench` 协议 2 声明入口、存储目录和独立的 `inspect` 入口。检查程序接收含 `buildId`、`directories` 的 JSON 参数，输出 `version`、`readable`、`writable`。仅安装切换时可执行制品明确声明的 `migrate`，由检查程序返回 `targetVersion`，Moon 负责停机、快照、切换日志与恢复。启动和回退只检查可写性。独立启动的服务由其启动者管理。

新增 shadcn/ui 交互组件时，按对应前端的 `components.json` 获取组件源码，在本地 UI 封装中接入 `@ui-sdk/react` 并保留现有主题和业务接口。

文件用途维护在 `devtools/project-purposes.json`，模块边界维护在 `devtools/project-modules.ts`。

`pnpm contract:check` 检查契约与生成类型，`pnpm typecheck` 检查类型，`pnpm boundary:check` 检查源码运行时依赖环并列出动态装配边界，`pnpm lint` 检查文件治理与代码，`pnpm build` 包含契约、类型检查及前端构建。新增顶层目录需在 `scripts/project-index.mjs` 登记职责；文件增删或重命名同步用途登记。静态无引用不能单独作为删除依据。

发行构建会静态解包并核对 NSIS 安装包，需要支持 NSIS 解码的完整 7-Zip CLI。默认查找 `C:\Program Files\7-Zip\7z.exe`，也可通过 `MOON_PACKAGING_7ZIP` 指向自有目录内的 `7z.exe`。这是 `desktop:build` 的发行验收前提，开发运行和前端构建不需要 7-Zip。

## 代码职责

- `src/`：正式React页面、共享组件、输入与读取状态；`src/lib/rpc/`共用本机和远程业务契约。
- `backend/`：本机 Node 服务、Pi 会话、材料与回执，以及插件发现、能力装配和生命周期管理。官方插件的前端、后台与共享工作台位于独立仓库 `nianagent-plugins`。
- `src-tauri/`：桌面启动、原生文件/目录选择、外部程序与本机进程所有权。
- `devtools/`：文件用途与模块边界登记；`scripts/`提供只读索引、共用治理规则、契约生成与构建打包。
- `.dev/`：Git忽略的开发数据、运行产物和过程记录。正式源码与用户工作区文件不在这里清理。

`AGENTS.md` 维护本地协作规则，保持 Git 忽略；内部过程材料放在 `.dev/`。

插件 SDK 单独按包版本交付，运行 `pnpm sdk:pack` 生成归档，无需构建桌面程序。管理组件通过 `@moon/plugin-sdk/management` 的 `createManagementUi(sdk.ui)` 组装，插件样式入口用 `@source` 包含该包的 management.tsx。组合组件随插件发布，复用宿主 React 和基础控件。

清单的 `requires.host` 和 `optional.host` 分别声明必需和可选接口的 semver 范围。市场和宿主使用同一版本表。前端读取 `sdk.host.features`，后台读取 `host.features`，只返回本入口声明且可用的接口名称。实际访问仍按 capabilities 分配，进程是否就绪由调用方查询。

全局快捷键由插件在 `contributions.hotkeys` 声明，宿主按启用周期注册，设置按稳定的 `id` 保存。声明 `desktop.hotkey` 后，普通快捷键的 `operation` 交给 `host.onHotkey`。原生输入使用 `input` 指定 `selection` 或 `capture`，另需声明相应能力，由 `host.onDesktopInput` 接收。文件和目录选择使用 `desktop.dialog` 的 `host.dialog.pickFiles` 和 `host.dialog.pickDirectory`。

页面目标使用 `{ pluginId, pageId, context }`。桌面提醒由宿主补充发送方 ID，`target` 标识同一条提醒，页面参数放在 `context`。工作台从 `moonContext` 读取上下文，应用内页面通过 `navigationTarget` 读取。共享工作台协议 2 在 `services.workbench` 中声明入口、存储目录和 `inspect`，有数据迁移时才提供 `migrate`。制品判断数据是否可写，宿主负责停止服务、备份和切换。

插件前端公开类型位于 `packages/plugin-sdk/web.d.ts`。官方插件包位于插件仓库的 `plugins/` 与 `packages/plugin-apps/`。

从设置中的“对外 MCP 共享”启用网关、设置固定端口、选择共享工具并复制 Codex/DSH 配置。可为每个 Agent 分配独立凭据，按需显示、轮换或撤销。会话绑定凭据身份。工作台 publish_version/open_version 返回不含访问凭据的固定版本深链（`#v2?draft=&version=&compare=`），聊天交付卡片和插件详情可直接打开页面。本机浏览器访问工作台无需登录。工作台校验 Host 和请求来源，写入笔记、Skill 等业务数据需同源请求或有效的本机服务凭据。调用 Moon 宿主能力需单独通过 RPC 鉴权。

设置中的“日志”页提供诊断查询、导出与工具活动记录。诊断可按界面错误编号、traceId、模块和时间定位；Node 与桌面日志字段一致，读取操作默认不记录 INFO。日志位于当前数据目录，保留 14 天；Node 和 Rust 常规诊断各限两个 8MiB 文件，工具活动记录按 10000 条、8MiB 先到限制保留。写入失败、丢弃计数和损坏记录明确呈现，不改变已经接受的业务结果。共享工具接口见 [MCP 网关契约](backend/mcp-gateway-contract.mjs)。

# Moon 应用与插件开发规范

本文件是插件规范的唯一正文。README 只引用本文入口，不复制维护插件协议；正式类型与示例以文中列出的源码为准。

## 应用开发选型

**架构总纲：工具自治、目录共享、协议互通、Moon 负责编排、Evework 负责连接。**

- **四类独立对象**：Project（`*work` 项目目录，长期资产、零 Agent 锁定）、Tool（共享工作台与独立原生应用/CLI，不依赖特定 Runtime）、Agent（Moon 主 Bot / Claude Code / Codex / Antigravity 等平等消费者）、Runtime（Moon 提供自主跨项目编排、包/进程托管与纯桌面原生扩展）。
- **六项跨模块核心契约**：Project Registry（对外 `projectId`，Moon 内部按需映射 `workspaceId`）、Project Context（各 Agent 保留原生 MCP 配置格式，不强造同步层）、Tool Contract（复用 `plugin-app-kit`，工具声明随业务模块单源维护）、ResourceRef（跨项目结构化交付物）、Project Run（统一异步任务执行与恢复）、Application Discovery（Moon 独占写入 `native-applications.json`，其他工具只读消费并按用户指定 → 本地/PATH → Moon 清单分层发现）。
- **彻底解耦红线**：业务页面、HTTP API 与内置 Streamable HTTP MCP 留在工作台或独立服务，工具间互联优先本地直连（CLI / HTTP / MCP），不把 Moon 宿主 RPC 或生态总线当作独立工具的强制依赖；`plugin-capability-registry` / `plugin-intent-router` / `plugin-resource-resolver` / `plugin-observer` 冻结扩张，仅服务纯宿主内扩展（如 `resource-monitor`）。
- 工作台仅监听本机，浏览器直接访问，无需登录。校验 Host 和请求来源，写操作要求同源或有效的本机服务凭据；内置 `/api/mcp` 使用独立本机凭据，Moon RPC 单独鉴权。独立启动与 Moon 托管启动共享稳定的业务数据目录。
- 管理页单列运行基座。按依赖声明区分工作台应用和独立插件。安装和启用时基座优先，停用时保留数据，卸载前先处理依赖。排序和常用项属于用户偏好。

工作台应用可显式声明 `moon.workbenchConfiguration: true`，通过已鉴权的工作台 RPC 调用 `saveWorkbenchConfiguration`，传入当前 revision 和完整 configuration。宿主按插件配置契约核对版本与内容，仅允许更新已启用的目标应用，返回新 revision。独立工作台使用自己的本地配置，不写宿主配置文件。

插件按需提供配置与生命周期管理、宿主扩展和 Agent 工具。桌面浮窗、会话标签和交付卡片可直接使用宿主扩展契约，无需创建业务应用。

需要业务应用时，按以下两种方式开发，可组合使用。

| 方式 | 适用场景 | 实现 |
| --- | --- | --- |
| 共享工作台 | 默认选择 | 在共享 Next.js 工作台开发业务页面和 API，复用组件与主题。 |
| 独立应用 | 业务需独立进程，或已有可复用程序 | 业务留在自研或第三方程序中，语言不限。薄插件通过[宿主后台能力](#应用插件的后台能力)接入调用，按需管理安装、更新、启停与卸载。 |

自研页面优先复用工作台，已有界面可直接打开，无界面工具无需补页面。例如 Social 用 Next.js 展示页面，由独立 Go 程序处理订阅和下载。

外部服务的[连接配置](#配置历史与降级)在 Moon 内完成。Moon 统一管理受管进程的启动、保活、停止与回收。资源分级见下方[运行策略](#运行策略)。

### 运行策略

按资源类型选择托管方式。核心窗口与输入优先就绪，业务模块、计划任务和插件延后恢复。共享 Node 运行时承载 Pi 和进程内插件，独立后台由宿主管理。

| 资源类型 | 生命周期约束 |
| --- | --- |
| A 类 · 原生钩子 | 由 Rust 核心托管全局热键和系统监听，使用 `moon.capabilities.backend` 声明桌面能力。禁止用 PowerShell、Node 或独立 WebView 常驻监听。 |
| B 类 · 轻量后台 | 文件工作栏、Memos 等按需启动，空闲时释放资源。 |
| C 类 · 重型服务 | 工作台和独立引擎默认按需运行，按下表选择启动与回收策略。 |
| D 类 · 多窗口 WebView | 未启用时不预建，停用或关闭独立浮窗时销毁对应 WebView 并注销专属监听。 |

Rust 核心壳的设计预算为 30–50 MiB，轻量原生监听预算低于 2 MiB。独立 WebView 的历史估算约为 100–120 MiB/窗，实际占用依平台和内容变化。

独立后台通过 `moon.appPolicy` 声明默认策略，用户可在插件设置中覆盖。随 Moon 启动使用 `appPolicy: "startup"`。原生事件激活仍由宿主管理。

| 策略 | 启动 | 回收 |
| --- | --- | --- |
| `demand` 按需运行（默认） | 首次调用 | 无调用、活动任务和显式保活时，空闲超时后回收 |
| `background` 后台运行 | 首次调用 | 手动停止或退出 Moon |
| `startup` 随 Moon 启动 | 启用或启动 Moon | 手动停止或退出 Moon |

运行管理中的停止保留启用状态，下次调用可重新启动。批量停止仅处理空闲后台。活动任务需确认，共享基座停止前展示受影响模块，外部工作台只能断开。停用和卸载始终释放受管资源。后台服务无需为进程存活申请 `keepAlive()`，仅宿主无法感知的工作需要显式保活。独立引擎可用 `host.reportActivity(count)` 上报当前活动任务数，任务结束后上报 0，供空闲回收和运行管理使用。

## 公共 SDK 与宿主扩展边界

Moon 与工作台共享以下五个 `@moon/plugin-sdk` 子路径的定义。独立工具按需使用前三项，通过本地 CLI、HTTP 或 MCP 直接互联，运行时无需启动 Moon。

| 子路径 | 适用范围 | 职责 |
| --- | --- | --- |
| `./project-registry` | 跨仓共享 | 合并项目登记与工作区，按目录匹配项目。对外以项目登记的 `id` 作为 `projectId`，按需关联 Moon 的 `workspaceId`。 |
| `./project-config` | 跨仓共享 | 读取、规范化及合并项目根目录的 `.moon-project.json`，保留未知扩展字段。 |
| `./resource-ref` | 跨仓共享 | 定义和校验资源引用、解析用途与结果，实际访问由资源提供者负责。 |
| `./capabilities` | 仅限 Moon 宿主内扩展，冻结扩张 | 维护已有的能力声明、提供者排序和能力清单读取。 |
| `./observe` | 仅限 Moon 宿主内扩展，冻结扩张 | 维护已有的观察主题、事件和点对点订阅协议。 |

独立工具不得新增对 `./capabilities`、`./observe`、宿主意图路由或宿主资源解析服务的依赖。共享 `ResourceRef` 数据格式无需接入宿主总线。

### 跨仓数据兼容

- `projects.json` 保持 v1，支持可选的 `workspaceMeta` 映射。`readRegisteredProjects` 只读合并登记信息，不初始化宿主目录或默认工作区。写入方为 `createProjectRegistry` 注入文件锁和原子写入方法。
- `readMoonProjectConfig` 在文件缺失时返回 `exists: false`，默认继承全局指令和技能，默认不继承 MCP。解析错误和其他读取错误向调用方传递。`mergeMoonProjectConfig` 只接受 `purpose` 和 `inheritGlobal` 中的已知选项，保留顶层及嵌套扩展字段，原子替换文件。`exists` 仅用于返回值。
- `ResourceRef` 必须包含 `version: 1`、`provider`、`kind`、`id`。`revision` 和 `snapshot` 可选。提供者按 `preview`、`read`、`attach` 或 `open` 解析，调用方根据返回状态判断可用性。
- **Git 仓库关联**（`git-repos`）使用可选的 `projectId` 关联项目并对外返回，`workspaceId` 仅兼容读取旧数据。深链通过 `repoId` 定位仓库，`ResourceRef` 的 `kind` 使用 `git-repo` 或 `project`。

### 项目信任与授权

- 主 Bot 由 Moon 宿主显式标记 `orchestratorRole: "main"`，或由本机 `MOON_ORCHESTRATOR_SESSION_IDS` 按逗号分隔的完整会话 ID 指定。项目 `role` 仅表达意图。勾选工具和 `MOON_ENABLE_ORCHESTRATOR=1` 均不授予身份。委托子会话和递归编排一律拒绝。
- 编排工具注册与调用均须核验本机来源和主 Bot 身份。缺失认证上下文、历史无来源队列和远程来源均不得列项目、提交委托、查状态、取消或管理调度。相同请求重放也需鉴权。
- 目标须已登记、可用且真实目录与工作区一致。权限按请求、父会话、项目上限 `maxPermissionMode` 和复用会话权限取最低值。父权限或复用会话权限无法确认时拒绝。项目配置损坏须显式报错。未创建配置文件时沿用全局上下文，已创建时仅显式开启 `inheritGlobal.mcp` 才继承全局 MCP。
- `projectTrust(cwd, decision)` 省略决定时读取批准状态，仅认证本机可批准当前配置或撤销。Moon 在 `agent/project-mcp-trust.json` 按真实目录保存 MCP 配置指纹和批准时间，另核验 Pi 目录信任。指纹覆盖项目服务、覆盖项合并后的定义及有效的 `autoEnableCodemode`。旧目录信任和工具发现缓存不能替代批准。配置变化后须重新核验，撤销不会删除服务配置。
- 普通会话只使用核验通过的项目快照，未获批时仅加载允许继承的全局配置。委托和无人值守执行前须调用 `authorizeProjectExecution`，以 `verifyProjectMcpTrust` 的 `ok` 判定。目录或配置异常时拒绝执行，无启用的项目服务且配置有效时免于 MCP 批准。

### Workbench 插件长期托管策略（Style A / B）与离线本地投影

共享工作台承载的 8 个工作台插件（原 `agents-md` 已合并入 `project-manager`）按业务形态长期固定为以下两种托管风格（以本文档定义为唯一规范术语），不再引入第三套并行托管模式：

| 托管风格 | 实现方式 | 适用场景 | 对应插件 |
| --- | --- | --- | --- |
| **Style A · 工作台直承** | 业务页面、服务端逻辑与同源 HTTP API（`/api/<module>/*`）直接托管在共享工作台（含独立后台进程时由工作台路由直接代理）；插件薄后台仅负责声明、启停与复用工作台 API 的 Agent/MCP 工具桥接。 | 重交互、重媒体/索引/流式接口，或自带独立进程的业务模块。 | `notes-workbench`、`skill-workbench`、`creator-workbench`、`image-workbench`、`session-workbench`、`social`（Next.js + 独立 Go 后台） |
| **Style B · 插件域复用（`businessRoute`）** | 核心领域逻辑保留在插件包（`packages/plugin-apps/<id>/host.mjs` 或轻量适配模块），通过 `apps/workbench/src/server/business.mjs` 的 `businessRoute(id)` 统一暴露 `POST /api/<module>/<operation>`，与宿主后台共享同一套 `activate(host)` 与 `operations` 契约。 | 偏配置、清单、项目管理等前后端共享同一命令契约的轻量领域模块。 | `git-repos`、`project-manager`（已合并原 `agents-md` 片段/模板库与批量同步能力） |

`board` 按独立应用接入。Moon 管理官方 CLI 的全局安装、托管或连接本机 `vb serve`，通过 CLI 提供 Agent 和 MCP 工具。业务页面直接打开官方 Inspector。

**独立运行时的数据与权限边界**

- Moon 独占写入 `native-applications.json`。工作台通过 `resolveApplication(id)` 发现本地应用，只读使用宿主清单。
- `readRegisteredProjects` 只读合并 `projects.json` 与 `workspaces.json`，不初始化默认工作区。项目管理通过 `createProjectRegistry` 登记、迁移、移除项目及更新元数据，独立运行时也可执行这些操作。
- 依赖桌面端的操作（如原生目录选择、项目授权和宿主 MCP 配置写入）在宿主不可用时须明确提示，例如返回 HTTP 424。目录选择可提供手工输入。禁止绕过宿主直接改写其私有配置。

### 宿主内部模块边界

`backend/plugin-host.mjs` 装配宿主模块并委派生命周期。各模块通过显式注入的接口协作，不直接访问宿主私有状态。共享工具授权和租约由 `backend/plugin-shared-tools.mjs` 管理，订阅由 `backend/plugin-observer.mjs` 管理。独立工具沿用跨仓公共契约。

### 宿主内互联兼容契约（冻结）

以下内容记录现有宿主行为，供维护兼容性时查阅。

1. **`ResourceRef` 资源引用与提供者 `resolve(ref, { purpose })`**（`packages/plugin-sdk/resource-ref.mjs`、`backend/plugin-resource-resolver.mjs`）
   - 引用结构为 `{ version: 1, provider, kind, id, revision?, snapshot?: { title, mimeType?, thumbnail? } }`；不包含宿主绝对路径或易变句柄。
   - 提供者按 `purpose: "preview" | "read" | "attach" | "open"` 解析，统一返回 `{ status, ref, purpose, path?, url?, mimeType?, size?, width?, height?, sha256?, data?, message?, candidates?, meta? }`；`status` 显式区分 `available`、`moved`、`missing`、`disabled`、`modified`、`ambiguous`、`offline`、`error`，禁止崩溃或静默失败。
   - 与既有原语对齐：`resourceRefFromMaterial` / `materialFromResolvedResource` 与 `MaterialReference` 互转；`resourceRefFromDelivery` 从 `PluginDelivery` 提取内嵌或封装的资源引用。
2. **`Capability Registry`**（`packages/plugin-sdk/capabilities.mjs`、`backend/plugin-capability-registry.mjs`）
   - 清单通过 `moon.capabilities.provides`（字符串或 `{ capability, priority?, kinds?, operations? }`）与 `moon.capabilities.consumes` 声明能力供需。
   - 多提供者默认归属按「用户/宿主显式默认归属 > 已启用且活跃 > 声明 `priority` > `pluginId` 字典序」排序，支持宿主操作 `plugins.listCapabilities` 与默认归属更新。
   - `capability-registry.json` 仅保留已有宿主兼容用途，独立工具不得依赖它发现服务。
3. **点对点 `Intent Router` + `openWorkbenchPage` 上下文传递**（`backend/plugin-intent-router.mjs`）
   - `plugins.dispatchIntent` / `host.intents.dispatch` 按 `capability + action`（或显式 `targetPluginId`）定位默认提供者，按需唤醒并传递 `payload` 与可选 `context`；提供者缺失或停用时返回明确 `provider_unavailable` / `provider_disabled`。
   - `plugins.openWorkbenchPage` 支持可选 `context` 对象（上限 4 KiB，编码为 `moonContext` 查询参数并透传 `workspaceId` / `intent`）。页面上下文仅供本次打开使用，持续订阅见下节。
4. **`projects.json` v1 增量工作区元数据**（`packages/plugin-sdk/project-registry.mjs`）
   - 保持 `version === 1` 向下兼容，在文档内增量支持可选 `workspaceMeta` 映射（`{ workspaceId?, label?, tags?, plugins?, updatedAt? }`），由 `createProjectRegistry.updateMetadata` 原子更新，并由 `readRegisteredProjects` 在离线本地投影下直接合并可读。

### 宿主内点对点订阅 `host.observe`（冻结）

- **独立模块与 SDK**：宿主侧由 `backend/plugin-observer.mjs` 独立实现（显式注入 `{ entries, capabilityRegistry, getApplication, logs }`，`backend/plugin-host.mjs` 仅薄装配），SDK 契约与主题解析由 `@moon/plugin-sdk/observe`（`packages/plugin-sdk/observe.mjs`、`observe.d.mts`）单源维护；同时通过 `plugin-app-process.mjs` / `plugin-app-worker.mjs` 双向桥接，使进程内插件与 `on-demand-process` worker 享有完全一致的接口。
- **消费者接口**：`await host.observe(topic, params, { signal, targetPluginId?, onChange })`，返回 `{ id, topic, provider, capability, close() }`。
  - `topic` 为两段以上命名空间标识（如 `sessions.recent`），优先精确匹配同名提供能力，其次匹配 `<namespace>.observe` 且 `kinds` 包含 `<kind>`（或为空）的提供者。
  - 消费者必须在清单 `moon.capabilities.consumes` 中声明对应能力，未声明将被宿主拒绝。
- **提供者接口**：提供者通过 `moon.capabilities.provides` 声明观察能力（如 `session-workbench` 声明 `capability: "sessions.observe"`、`kinds: ["recent"]`），并在 `activate(host)` 返回对象上实现 `observe(topic, params, { signal, emit })`（可返回清理函数）。
- **按需建连与即时释放（绝不做通用跨进程 Event Bus）**：
  - 仅在存在活跃消费者时建连并按需唤醒提供者；无消费者时不得后台空转广播。
  - 消费者 `signal` 中止、调用 `close()`、冻结或退出，或提供者停用/冻结/退出时，宿主立即中止订阅并释放底层连接，向消费者推送 `{ type: "closed", reason }`；提供者 worker 在所有活跃观察释放后恢复正常按需空闲回收。

### Project Run 即时委托

- 本机授权主会话在运行时获得 `projects_list`、`project_run`、`project_run_status`、`project_run_cancel`。子会话不继承编排身份。查询、取消和复用均限原主会话。
- `project_run` 需要已登记的 `projectId` 和非空 `prompt`。默认新建子会话，可用 `sessionId` 复用同项目空闲子会话。默认权限为 `workspace`，可请求 `read-only`。使用配置顺序中首个含模型的连接及其首个模型，思考等级优先使用 `off`，不支持时按 Pi 返回的等级顺序选择最低可用等级。没有可用等级时拒绝提交并提示检查模型配置。排队结束时再次核验项目、工作区、MCP 和权限。
- 调用方可提供 `requestId`。同一标识在索引保留期内只接受一次，执行参数或归属变化会拒绝重放。原子保存到 `project-orchestrator/runs.json` 后才发布任务。默认异步返回 `requestId`、`runId`、`sessionId` 与状态。每个调用可独立选择 `mode: "sync"`，等待默认 120 秒，至多 300 秒。等待超时或需要审批时返回当前状态，任务继续保留。
- 查询和取消传 `runId`。排队任务可直接撤下，运行中以 `cancelRequested` 表示已请求停止，`stopError` 表示停止未确认。最终状态按会话回执判断。重启后按需读取回执，结果不明时保留 `unknown` 供核对，不自动重发。状态保存失败会返回 `persistWarning`。默认并发 3 个，索引保留最近 200 条，另保留超出上限的活跃任务及子会话归属。
- `artifacts` 接收至多 32 个 ResourceRef v1，每项至多 8192 字符。文件由材料服务准备，跨项目文件须匹配同一主会话已完成任务的交付记录，真实路径须在来源项目内。非文件引用以结构化 JSON 随提示传入。完成后按对应会话轮次提取 `summary` 和 `artifacts`，提取异常见 `artifactWarning`。

### 定时任务与无人值守

- 本机主 Bot 用 `schedule_manage` 管理本会话创建的项目任务。`list` 在分页前按归属过滤，`runs` 需要 `taskId`，`cancel` 需要调度运行的 `runId`，`delete` 需要 `taskId` 与当前 `revision`。写操作可提供 `requestId`，重试须沿用原参数。每页最多 100 条。本机桌面保留全部任务管理权限。远程及无可信来源的请求均拒绝。
- `create` 需要 `projectId`、`prompt`、`timing`，可选 `name`、`permissionMode` 和初始状态 `active` 或 `paused`。排期复用 `ScheduleTiming`，手动任务保持 `manual`。创建时沿用即时委托的模型与思考等级选择规则，触发时使用已保存的模型和等级。宿主内部记录主会话、项目与真实目录，随运行认领保存，不向工具或 RPC 开放设置。
- 调度服务负责认领和执行回执。普通 Agent 任务和多步骤中的 Agent 动作在保存及每次触发前核对工作区、登记项目、模型和 MCP 批准。定时、补跑与立即运行复用 Project Run 的会话执行入口，沿用调度分配的会话和请求标识。实际权限受保存权限、项目上限及适用的主会话权限约束。
- 取消先记录请求，再按本轮会话和运行标识停止。启动中收到取消时，在取得运行标识后补发停止。停止未确认时保留诊断，最终结果以会话回执为准。重启只核对原运行。自动触发时授权检查失败，或运行结果无法确认，暂停仍处于活动状态的同一修订排期，核对后由本机恢复。

### Pi 宿主兼容桥接

工作台业务工具优先通过独立的 `/api/mcp` 接入。Moon 的通用生态桥接默认关闭，不影响插件各自声明的 Pi 工具和共享工具网关。

宿主可为单个会话显式传入 `scope.includeEcosystemBridge: true`。管理员也可在启动 Moon 时设置 `MOON_ENABLE_ECOSYSTEM_BRIDGE=1`，为整个进程开启兼容模式。会话显式指定 `false` 时拒绝注入，`MOON_DISABLE_ECOSYSTEM_BRIDGE=1` 优先于所有开启选项。项目配置和历史工具选择不会开启桥接。

启用后仍受会话工具选择和权限审批约束。

- `moon_discover_capabilities` 查询宿主能力，仅在 `includeSharedTools` 为真时附带共享工具摘要。
- `moon_resolve_resource` 仅支持 `preview`、`read` 和 `attach`。从 `ref`、`refs`、`material`、`delivery` 中指定一项，批量上限为 256。
- `moon_dispatch_intent` 按写操作处理，必须提供 `capability` 和 `action`，可用 `targetPluginId` 选择提供者。禁止通过该入口调用 `openPage` 获取页面凭据。

## 范围与版本

Moon 是本地 agent 应用。插件运行扩展主要沿用 Pi；Moon 核心掌握页面结构，插件通过有限入口提供功能。

**本文是已确认的插件规范。Moon 前端接口版本为 1，运行扩展使用 Pi 1.6.0。** 正式类型、包声明和接入示例见“接口与实现状态”。

- 规范确认日期：2026-10-17。
- 本次参考基线：制定规范时的 Pi 1.3.0 及其对应官方文档；DSH 官方仓库当时的实现。DSH 的 master 链接会随上游更新，不表示未来版本自动成为 Moon 规范。
- 本文适用于内置插件和外部插件。默认随应用提供不等于核心，也不赋予额外界面权限。

开发者从本文查明允许的功能和位置，再阅读所用 Pi 版本及 Moon 正式接口；外部参考链接需要网络。

## 核心与插件边界

按职责划分，不按是否默认内置划分。核心保证基础会话成立，插件扩展具体功能。

| 对象                                             | 归属与职责                 |
| ------------------------------------------------ | -------------------------- |
| 启动、窗口、主导航、模型与凭据配置               | 核心                       |
| 工作目录、会话创建、历史、分支和草稿             | 核心                       |
| Agent 运行、停止、状态及宿主审批                 | 核心接入 Pi                |
| 输入框、用户附件、正文、工具记录和消息操作       | 核心                       |
| 插件安装、启停、详情、注册接口和容器             | 核心                       |
| 文件浏览、预览、交付展示、Git 差异、浏览器操作等 | 插件                       |
| 工具、事件、命令、模型提供方、MCP 等运行扩展     | 插件通过 Pi 支持的契约注册 |

Pi 提供插件运行能力，但不规定 Moon 的网页导航或布局。核心可在内部按模块组织，不因此把所有核心职责开放为第三方可替换区域。

**参考事实：** [Pi 1.3.0 扩展文档](https://github.com/earendil-works/pi/blob/v1.3.0/packages/coding-agent/docs/extensions.md)列出了工具、事件、命令、会话数据及提供方等插件能力。

## 允许的前端入口

只开放以下四类贡献。插件可以只提供其中一类，也可以完全没有前端。

| 贡献         | 位置与规则                                                         |
| ------------ | ------------------------------------------------------------------ |
| 工具         | 在会话配置中由核心统一展示和选择；插件提供工具定义。               |
| 独立插件页面 | 入口在插件列表和详情内；核心负责打开、返回和页面容器。               |
| 会话右侧标签 | 插件提供入口和标签内容；核心决定打开、切换、关闭、宽度及会话归属。 |
| 轮次交付卡片 | 插件提供结果类型与卡片内容；核心放入所属轮次末尾的交付区域。       |

插件详情中的版本、来源、配置、启停和影响范围是核心管理界面，不构成新的业务入口。

不开放主导航、会话顶部、输入框工具栏或任意消息位置的自定义组件；不提供包裹整个会话页面的 `children` 接口。插件卡片不得接管消息列表，插件标签不得接管主区布局。

app 入口可以在本机回环地址托管独立工作台页面（mcp-service 与 notes-workbench 先例）：仅 127.0.0.1、独立 token，并在 effects 中登记监听与影响。此类页面不属于上述四类贡献，核心提供插件管理中的启停、配置和打开入口；页面拥有自己的运行环境，与宿主窗口不共享 React、状态或事件。托管页面若为预构建产物，应按文件版本载入，并在详情页提供重载操作；重载只替换页面资源，不重置监听与数据。

**参考事实与 Moon 差异：** DSH 使用父级声明的插槽与右侧标签注册，还支持更广泛的组合和覆盖。Moon 只采用“注册内容、宿主决定位置”的关系，不复制完整通用插槽框架。代价是插件只在上述位置表达功能。

来源：[DSH 插槽协议](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-slots/README.md)、[DSH 右侧栏](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-right/README.md)。

## 结果展示与轮次

| 信息                                 | 展示位置                         |
| ------------------------------------ | -------------------------------- |
| 执行过程、参数、工具输出、失败和中断 | 对话流中对应的工具记录           |
| Agent 解释、总结、普通链接和图片     | 正常消息正文                     |
| 明确交付的文件、报告等结构化结果     | 本轮收尾正文之后、消息操作区之前 |
| 文件预览、差异详情、浏览器操作       | 会话右侧标签                     |
| 安装、连接与全局配置                 | 插件详情或从详情打开的独立页面   |

“轮次”是一条用户请求引起的完整执行过程，包含中间多次模型调用和工具调用。不能把 Pi 的每次内部模型调用都当成用户轮次。

交付区位于轮次末尾；轮次中断时只保留已经明确形成的有效结果，不生成成功交付状态。普通工具输出不会自动成为交付卡片，插件必须明确提交交付数据。宿主不从任意文本中猜测成果。

参考：[DSH 交付展示](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-deliverables/README.md)。

## 文件列表归属

文件目录树、交付文件清单和变更文件清单归文件插件。用户添加到消息中的附件列表归核心。

| 对象                           | 归属与位置                                 |
| ------------------------------ | ------------------------------------------ |
| 工作区目录树、文件列表         | 文件插件；会话右侧“文件”标签。             |
| 本轮交付文件清单               | 文件插件；轮次末尾交付卡片。               |
| 本轮变更文件清单、Git 差异     | 文件插件；末尾摘要，右侧查看详情。         |
| 文件预览、外部编辑器打开       | 文件插件；右侧标签，编辑器配置在插件详情。 |
| 用户输入附件列表               | 核心；输入区及发送后的用户消息。           |
| 会话工作目录、基础文件工具执行 | 核心与 Pi 运行层。                         |

Web SDK 1.4 的 `context.reference` 返回草稿接收结果 `added`、`existing` 或 `rejected`，不代表消息已发送。声明 `web.files` 的插件通过 `host.files.copyPath` 复制路径，失败时向用户提示。

停用文件插件后，目录树、专用预览和专用卡片渲染停止；用户附件、基本对话及 Pi 基础文件工具继续工作。历史交付仍保留核心可读的名称、路径和摘要。

文件插件默认启用也不获得特殊布局权限，只通过右侧标签与末尾交付卡片呈现功能。

**参考事实：** DSH 文件树是注册到右侧栏的独立 UI 包，拥有自己的目录查询和展开状态。这支持文件内容与宿主容器分离，但不要求 Moon 复制其全部文件系统架构。[DSH 文件树](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-files/README.md)。

## Pi 运行能力与界面适配

运行扩展遵循使用版本的 Pi 接口，包括工具、事件、上下文处理、命令、提供方及 MCP 等；不是把 Pi 的终端界面原样搬到网页。

| 能力                                   | Moon 的目标处理                                                      |
| -------------------------------------- | -------------------------------------------------------------------- |
| 工具、事件、上下文处理和命令等         | 按 Pi 接口运行，在详情列明影响。                                     |
| 命令调用                               | 核心输入处理命令文本，不新增插件按钮或候选入口。                     |
| `confirm`、`select`、`input`、`editor` | 核心统一呈现在该插件的右侧交互标签；无自定义前端的插件使用标准内容。 |
| 通知、状态、文本 widget                | 收入对应插件右侧标签，不增加全局提示区或输入框周边区域。             |
| 终端自定义组件、页头和页脚等           | 不直接转换为 Web；需要界面时声明 Moon 前端贡献。                     |

插件业务确认和 Moon 宿主审批保留各自身份。前端组件不能直接改写核心运行、停止或审批状态；运行扩展只能按 Pi 对应接口定义影响执行。

**兼容边界：** 不承诺任意 Pi 插件的终端 UI 原样兼容。Pi 本身也区分运行模式；RPC 支持部分交互请求，不能承载完整终端组件。[Pi RPC UI 文档](https://github.com/earendil-works/pi/blob/v1.3.0/packages/coding-agent/docs/rpc-extension-ui.md)。

## 包结构与接入路径

一个插件包包含元信息、可选 Pi 入口、可选 Moon 前端入口与影响声明。工具、页面、标签和卡片均为可选贡献，不要求为无界面插件编写前端。

| 约定     | 目标行为                                                                 |
| -------- | ------------------------------------------------------------------------ |
| 包来源   | 支持本地、npm、Git 来源；沿用 Pi 的运行资源组织。                        |
| 前端资源 | 外部插件发布预构建前端资源，由宿主加载，不修改或重新编译 Moon。          |
| 共享依赖 | 前端复用宿主 React、公共组件及主题。                                     |
| 注册     | 独立页面、右侧标签、交付卡分别注册并记录所属插件；贡献 ID 冲突明确报错。 |
| 接口版本 | 发布包注明适用接口版本，宿主识别不兼容状态。                             |

接入时先判断是否只需要 Pi 运行扩展；需要界面时，再选择允许的贡献位置。配置归插件详情，会话操作归右侧，交付摘要归轮次末尾。

**正式接入：** 带 Moon 界面的外部包在 package.json 的 `moon` 字段声明接口版本、入口和贡献；前端发布为预构建的单文件 ES 模块，默认导出接收宿主 SDK 的工厂。模块通过 SDK 使用宿主 React 和公共组件，不在 bundle 中重复包含 React。静态资源通过 `sdk.resource(path)` 获取，停用时由宿主释放资源 URL。

参考：[Pi 1.3.0 包文档](https://github.com/earendil-works/pi/blob/v1.3.0/packages/coding-agent/docs/packages.md)、[DSH 前端模块加载](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/modules/README.md)。

## 布局约束与生命周期

插件前端与宿主在同一页面运行，以 React 组件接入。核心管理容器的位置、尺寸、排序、打开与关闭；插件负责容器内部内容。

| 规则               | 具体要求                                                                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 样式与访问         | 使用局部样式、共享主题和公开接口；禁止修改宿主 DOM、覆盖全局样式或依赖未公开内部实现。                                                                                                                                 |
| 加载失败           | 保留明确的插件错误状态和已打开标签，允许重新加载恢复；首次加载失败也在会话插件入口页提供错误及重试。组件渲染错误由所属边界呈现，插件代次更新后重新挂载标签和交付组件。只有确认停用、移除或贡献已删除时才移除对应标签。 |
| 停用清理           | 移除入口和组件，释放所属订阅、监听及后台资源。                                                                                                                                                                         |
| 会话切换           | 内容与会话身份绑定，异步结果不能写入其他会话。                                                                                                                                                                         |
| 运行期间启停或升级 | 不在正在执行的轮次中替换扩展代码；在空闲边界重建受影响实例并说明生效状态。                                                                                                                                             |

前端 SDK 和会话 context 的操作固定创建界面时的 `generation` 与 `webGeneration`。资源和前端缓存使用 `webGeneration`。只修改 Web 时，现有 Pi 工具继续使用原 `generation`，旧界面提交会收到刷新指引。应用操作在受理及取得执行租约时核对代次。配置、操作参数、结果和共享工具参数按声明类型校验。

原生 Pi 和进程内应用入口共用执行来源记录。更新已执行的原生代码后，重启 Moon 应用新构建。显式声明 `appRuntime: "on-demand-process"` 的应用可以在安全边界切换独立子进程。

不引入 iframe、另一套隔离系统或配套跨框架通信。这里是协议、布局和生命周期约束，不是阻止同页面代码操作 DOM 的安全沙箱。

**参考事实：** DSH 通用插件前端链路加载脚本并在宿主 React 树中渲染注册组件。Moon 借鉴这条关系，不照搬 DSH 完整动态模块与布局系统。

来源：[DSH 加载实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/modules/src/client/system.ts)、[DSH 渲染实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-renderer/src/client/scoped-slots.tsx)。

## 配置、历史与降级

用户应能在 Moon 插件详情或配置页设置连接参数、测试连接和查看状态，无需打开外部应用。插件启动时复用已保存的配置。仅连接用户已有服务时，默认不接管其启停、更新和卸载。

| 对象                       | 规则                                                             |
| -------------------------- | ---------------------------------------------------------------- |
| 插件配置                   | 插件定义字段，宿主按插件持久化，凭据通过 `host.secrets` 单独保存。 |
| 会话内状态                 | 绑定会话；与历史有关的数据按当前分支恢复。                       |
| 交付记录                   | 保存插件来源、结果类型、数据版本、展示数据、文本摘要与所属轮次。 |
| 插件缺失、停用或结果不兼容 | 核心显示保存的摘要，不执行插件重新生成历史结果。                 |
| 文件内容                   | 交付保存文件引用，不默认复制全部内容或建立文件版本仓库。         |

文件引用不保证原文件永远存在或内容不变。预览读取当前可访问的文件，文件消失时明确反馈，不伪装成历史内容快照。

**参考事实：** Pi 区分跟随分支的工具结果数据、非模型上下文持久数据和会话外存储。交付记录字段见下方正式接口。[Pi 状态规则](https://github.com/earendil-works/pi/blob/v1.3.0/packages/coding-agent/docs/extensions.md#state)。

## 影响范围与启停语义

插件详情必须让用户看懂插件做什么、会出现在哪里，以及何时生效。

| 展示内容                           | 数据依据                           |
| ---------------------------------- | ---------------------------------- |
| 工具、命令、运行钩子及其他注册能力 | 宿主实际发现的注册项。             |
| 页面、右侧标签和交付卡片           | 该插件声明并实际注册的贡献。       |
| 文件、浏览器、网络、进程等外部影响 | 作者声明，明确与实际注册信息区分。 |
| 安装、启用、运行状态与业务连接     | 各自真实状态，不混为一个“可用”。   |

未声明不能显示为“没有影响”。取消选择某个工具，不等于停用插件的事件钩子；工具是否可调用遵循 Pi 对应工具暴露方式和 Moon 正式配置契约。

## 应用插件的后台能力

每次 `activate(host)` 获得独立的生命周期作用域。完整签名见 [PluginHostContext](../backend/plugin-app.d.mts)。`host.scope.guard()` 检查当前是否接受业务，`onDispose` 登记资源回收，`setTimeout` 和 `setInterval` 返回取消函数。宿主在停用时中止作用域信号。

`host.processes.exec` 接受可执行文件和 argv 数组，返回退出码、stdout、stderr 和耗时。二进制输出选择 `encoding: "buffer"`。按需后台可声明 `appCloseMs`（默认 2000，范围 1000–4000 毫秒），声明 `processes.closeExec` 后上限为 10000 毫秒。关闭时仅清理本插件创建的资源。空闲可回收的子进程可组合 `onQuiesce: "stop"` 和 `onUpdate: "stop"`，已受理的执行仍由宿主等待。常驻服务使用 `supervise`，明确声明冻结时保留或停止。需要 Windows Job Object 保护时设置 `requireManaged: true`，缺少启动器会拒绝执行。

`host.tasks.run` 按 key 阻止重复执行。任务可以通过回调中的 `exec` 执行同一冻结策略的命令，通过 `report` 更新进度；`handle.done` 在成功、失败和取消时均返回终态快照。全局诊断会显示 `safeSummary`、任务类别和进程名称，请使用固定业务文案。

`host.storage` 以插件目录为根读写 JSON，`updateJson` 比较 revision 后提交下一版本。`host.secrets` 以组为单位保存字符串凭据，旧文件迁移成功后才移除源文件。凭据存于本机私有文件，插件应控制其展示与传输。

### 任务中心动作

按需后台可在 `moon.operations.<操作名>` 声明可编排的全局操作。宿主使用清单 ID、操作名与 `action.major` 查找动作。当前支持以下声明，完整实例见官方插件仓库的 `packages/plugin-apps/memos/contract.mjs`、`opencli/task-contract.mjs` 和 `task-scripts/package.json`。

```js
{
  scope: "global",
  actionOnly: true,
  action: {
    title: "创建私密笔记",
    major: 1,
    effect: "write",
    unattended: true
  },
  input: {
    type: "object", additionalProperties: false,
    properties: { content: { type: "string", title: "笔记内容", minLength: 1 } },
    required: ["content"]
  },
  output: {
    type: "object", additionalProperties: false,
    properties: { name: { type: "string", minLength: 1 } },
    required: ["name"]
  }
}
```

- 使用同一份操作清单构建并注册 `operations[name].execute(input, context, signal)`。返回符合 output 的对象。后台入口收到宿主注入的 `context.task`，包含 runId、taskId、taskRevision、stepId、attemptId、trigger。任务不会提供虚构的聊天会话。操作应响应取消并自行检查业务权限。
- 正式执行时 `context.task.outputReferenced` 表示后续步骤是否绑定了该步输出。需要按运行回收临时资源的按需后台可声明 `moon.sessionHooks.taskShutdown`，指向仅限内部使用的 `toolOnly` 空对象操作，不能作为动作或工具发布。任务结束、失败或取消时，宿主在释放任务租约前向仍在运行的原后台传入 `context.task = { runId, phase: "shutdown" }`，最多等待 5 秒。清理应幂等、响应取消，失败须提供诊断，不改变已执行步骤的结果。插件仍需处理过期与退出清理。
- 可选 `action.preflight: true` 要求按需后台同时实现 `operations[name].preflight(input, context, signal)`。仅由任务中心在核对及运行前调用，限时 15 秒。默认检查完整的固定输入，禁止动态绑定。仅依赖账号、实例等外部环境的动作可声明 `action.preflight: "environment"`，此时检查始终接收空对象，不能与 pinnedFile 组合。正式执行仍校验完整输入，允许绑定前序输出，插件在写入前须重新比对目标摘要。检查只读，不启动目标、不改变业务数据，返回 `{ fingerprint, summary? }`，分别为依赖状态的 SHA-256 小写十六进制摘要和可选的用户核对文本（不得包含凭据，不写入任务记录），失败使用可安全展示的操作错误。正式执行时 `context.task.fingerprint` 为已核对的摘要。声明 `pinnedFile` 时 `context.task.filePin` 提供规范路径 `path` 与 `sha256`，Windows 受管执行可传给 `host.processes.exec` 的 `filePin` 以锁定原文件。检查方法不作为普通插件操作、Pi 或 MCP 工具发布。
- `effect` 可取 read、write、launch、execute。仅明确允许 unattended 的动作可以保存排期。可选 resource 为 browser、desktop、process、agent，前两者在同一宿主内按运行互斥。用 pinnedFile 指向要校验内容的固定脚本字段。修改清单、插件构建、配置或已确认脚本后，任务可能需要重新核对并保存。
- `actionOnly: true` 禁止从普通 pluginCall 调用该操作。不可同时声明为 Pi 工具或 MCP 入口。未声明 action 的操作、toolOnly 操作和会话专属操作不出现在动作目录。旧宿主可能忽略新元数据，专属操作的实现还需检查 context.task。
- 编辑器读取字段 title、enum 与 picker（file 或 folder）。使用 fixed 禁止绑定动态目标。使用 fromOperation 要求引用同一插件指定操作的返回值，业务方仍需核对运行归属。首版支持顶层字段引用和字符串参数数组，输出只在本轮内传递。密码与令牌使用插件自身的凭据服务，禁止填入明文任务参数。
- 主版本内保留已有输入语义、输出字段和授权边界。破坏性变化提升主版本，需并存时另设操作名。动作停用或版本不符时保留原定义，不按标题寻找替代操作。

## 对外共享工具与 MCP

### 从业务能力设计工具

每个应用新增或修改业务功能时，同步维护内置 Agent 和外部 MCP 共用的工具契约。审查从用户实际能完成的工作开始，沿页面请求追踪到工作台路由、独立服务、原生命令和插件后台。仅有 `status`、启动或停止入口不能算完成业务接入。已有工具若能完整表达同一操作，复用现有工具。

1. 能通过参数、配置和已授权资源独立完成的业务操作，默认同时提供给内置 Agent 和 MCP。覆盖查找目标、获取详情、预览、提交、查询进度、回执和失败恢复。后台只生成执行清单时，描述必须说明实际执行仍在外部完成。
2. 业务校验、版本冲突、幂等、账号绑定和事务继续由原业务服务负责。插件适配工具参数和结果。工作台使用宿主提供的 `service.isRunning()`、`baseUrl()` 与 `requestHeaders()`。独立服务有现成的工作台代理时复用代理。固定方法和路由，限制路径变量，禁止把任意 URL、请求头或后台方法名开放为工具参数。
3. 保留原有预览 ID、版本号、请求 ID、摘要和人工确认，不自动代填同意。超时或断连后先查询实际结果，禁止自动重放不确定的写入。
4. 对依赖当前聊天、宿主审批、现场选择或任务中心锁定文件的步骤保留专属入口。可分离的业务部分仍需接入。例如选图器留在界面，搜索、按票据登记和上传图片可独立调用。密钥录入、登录配对、系统权限请求及原始敏感配置查看留在本机管理页。
5. 维护插件时逐项核对工具定义、真实执行方法和清单。若要求验收，应从正式 Agent 或 MCP 入口执行真实业务请求并检查数据变化，不能只检查工具目录或服务状态。

### 工具聚合原则

聚合的目的是让 Agent 和 MCP 客户端用少量稳定入口覆盖完整业务，减少每轮对话加载的工具描述和参数。业务能力增加时，工具列表应保持精简。

- 同一插件默认共用 `read` 和 `run`，查询走 `read`，有副作用的操作走 `run`，无对应操作的入口省略。新增功能优先追加子命令，删除、分享等操作也按读写归类，不按页面、资源、接口或风险等级拆分工具。
- 聚合入口自带帮助，不额外注册 `help`。顶层描述只写可检索的业务范围、影响和调用方式。传 `{}` 获取当前入口的目录，传 `{ operation, help: true }` 查询单项参数，传 `{ operation, args }` 执行。已知用法可以直接执行。
- 简单的单功能插件可直接暴露工具。多操作插件仅在确需客户端原生参数结构、专属交互或兼容既有调用时保留独立工具，同一能力只提供一条执行路径。

### 工具声明与共享

Moon 内置 Agent 和外部 MCP 共用插件最终声明的工具。内置 Agent 使用 `moon.piTools[].name`，外部使用 `<plugin-id>__<sharedName 或 name>`。共享候选默认开启，用户授权默认关闭。插件决定哪些操作聚合、哪些独立，宿主只注册、授权和执行声明的工具。无需全局发现工具，也不通过会话状态改写工具列表。

| 工具声明 | Moon 内置 Agent | 对外 MCP 授权目录 |
| --- | --- | --- |
| 省略两个开关，或均为 `true` | 可用 | 可选，需用户授权 |
| `shareable: false` | 可用 | 不出现 |
| `pi: false` | 不出现 | 可选，需用户授权 |
| 只声明业务 `operations` | 不出现 | 不出现 |

两个开关相互独立。普通工具省略 `shareable` 即可，旧声明 `shareable: true` 继续有效。升级已有插件时逐项检查曾省略此字段的工具，依赖聊天审批、聊天文件交付、专属 UI 或当前会话的入口必须显式设置 `shareable: false`。会话钩子、任务专属操作和任务中心的内部 preflight 方法不得作为外部工具。业务自身的预览与预检保留为独立操作。独立工具使用调用参数或插件配置确定目标，外部相对路径没有聊天工作区可用。跨调用引用按可信的 `context.actorId` 和 `context.credentialId` 隔离，不能把缺失的聊天 ID 当成共享会话。

对外局部名须匹配 `^[a-z][a-z0-9_]{0,47}$` 且在插件内唯一。若 Pi 名含连字符或超过长度限制，须指定合规的 `sharedName` 才能共享。为兼容旧清单，未声明共享开关且缺少合规默认名的工具仍可在 Pi 使用。显式声明的非法共享名和重复共享名会被拒绝。写工具如受插件只读配置限制，声明 `disabledWhenReadOnly: true` 并在执行端复核权限。

正式工具必须返回包含 `content` 的工具结果。官方插件已有独立业务操作时，可用 `@moon/plugin-app-kit/named-tools.mjs` 的 `declareOperationTools(resource, specs)` 逐项指定 `target`、名称、说明、严格输入 Schema 和影响提示。构建时合并返回的 `operations` 并导出 `piTools`，激活时调用 `bind(application)` 绑定执行方法，原业务接口保持不变。仅选择适合 Agent 的输入和结果，必要时通过第二个参数提供专用处理方法。不得把配置密钥、工作台登录链接或内部管理接口直接交给调用方。同步更新包清单中的 `moon.operations`、`moon.piTools` 和 `moon.contributions.piTools`。

MCP 共享页按顶层工具选择。选中聚合入口后，其下所有子命令随入口共享，包括后来加入的子命令。内置帮助随入口授权，既不需要单独勾选，也不能查看其他入口的目录或参数。查询 `run` 的帮助仍需有该入口的权限，客户端可能按写工具请求审批。

按需后台可用 `sessionHooks.sharedShutdown` 指向一个 `toolOnly` 空参数操作。MCP 按插件代次、Agent 和凭据隔离，最后一次调用结束后空闲五分钟或已使用的授权被撤销时，宿主用原身份通知后台结束会话。插件在会话期间用 `keepAlive` 保活，关闭时仍须兜底释放。共享工具可声明 `summaryCommands` 固定命令名列表，可写成 `主命令 子命令` 精确匹配前两个参数，宿主只提取已声明命令、参数数量、输入方式及结果块长度，不记录参数原文。

### 复用业务操作和工作台 API

官方插件可从 `@moon/plugin-app-kit/business-tools.mjs` 引入 `businessTools` 和 `workbenchCommand`。它们复用下方的 `createCommandTools`。`businessTools.groups` 的键仅用于组织代码，各组按读写影响合并到 `read` 或 `run`。字符串映射复用已声明的普通操作及其输入 Schema。HTTP 映射须提供严格参数对象和固定路由，按工作台契约决定是否解包 `value`。使用 `project` 提取允许返回的字段，禁止返回服务凭据、浏览器邀请链接或登录会话。

```js
const business = businessTools({
  id: "example",
  label: "作品管理",
  operations: appOperations,
  guide: "先查作品列表，再按 ID 读取详情。",
  groups: {
    read: ["read", "查询作品", {
      list: "listWorks",
      detail: workbenchCommand("按 ID 读取作品。", detailInput, ({ id }) => ({
        path: "/api/example/detail", method: "GET", query: { id },
      })),
    }],
  },
})
```

已有命令工具时，用同模块的 `combineTools(commands, business)` 合并，构建和激活都使用合并结果。只有业务工具时直接使用 `business`。构建时合入最终的 `operations` 和 `piTools`，激活时调用 `bind(application, service)`，纯本地操作可省略 `service`。若配置含只读策略，传入 `respectReadOnly: true`。同一入口不得混合只读和写入命令。

图片工作台和 Social 分别在各自的 `read({})` 与 `run({})` 中提供查询和写入目录。例如用 `social__run({ operation: "submit", help: true })` 查看发布参数。保存草稿和提交发布计划共用 `social__run`，提交时必须沿用预检的请求 ID、目标及摘要。

### 可选的命令工具

官方插件可从 `@moon/plugin-app-kit/command-tools.mjs` 导入 `createCommandTools`。将现有 `declareApplicationTools` 的返回值传入，在插件自己的 `agent-tools.mjs` 完成组合。简单插件可直接声明专用工具。

```js
export const agentTools = createCommandTools(toolContract, {
  id: "memos",
  label: "Memos",
  summary: "备忘录、评论和附件",
  guide: {
    read: "按关键词用 search_memos，按条件或分页用 list_memos。",
    run: "更新前核对原文，永久删除前核对目标。",
  },
  splitRead: true,
  scopes: { read: "检索备忘录、评论与附件", run: "创建或编辑备忘录、发表评论、传输附件、永久删除备忘录或附件" },
})
```

- 在 `build-app.mjs` 合并 `agentTools.operations`，导出 `agentTools.piTools`，同步清单的 `operations`、`piTools` 和 `contributions.piTools`。在 `app-entry.mjs` 对已通过 `exposeApplicationTools` 绑定执行函数的应用调用 `agentTools.bind(application)`。交付卡片等单操作包装在绑定前完成。
- 聚合入口的 commands 由命令路由生成，含名称、描述、读写影响及输入 Schema，供本机设置页检索和展示。它不进入 MCP 工具列表，也不增加授权层级。使用 readOnly 配置的插件可声明 respectReadOnly，生成的写工具带 disabledWhenReadOnly 标记。只读期间暂停共享并保留选择，插件仍须在执行时拒绝写入。
- 默认 `splitRead: true`，按操作影响生成 `read` 和 `run`。旧版只使用 `run` 的同类操作可显式设置 `splitRead: false`。混合读写的命令组在声明阶段报错。确需独立原生参数的工具可列入 `standalone`，保留自己的 Schema 与授权，不进入聚合目录。
- 可用 `groups: { 入口名: [操作名, ...] }` 显式分组，每个非独立操作只属于一个入口，组内读写一致。`guide` 按入口名提供流程说明，组合多个模块时分别合并。字符串形式仅用于所有入口共用的说明。独立工具和其他组的操作不得列入本组指引。
- 仅空对象 `{}` 返回本组流程、操作名、简述和必填字段。`{ operation, help: true }` 返回本组指定操作的名称、入口、描述、原始输入 Schema、读写影响和 annotations。两者均在业务分发前返回，不能执行任何子命令。带 `help: true` 时不得传 `args`。缺少操作名的非空请求、跨组查询和未知操作均报错。
- 旧的聚合 `<插件>__help` 不再注册，不自动将其授权迁移到读写入口。客户端刷新工具列表后使用已授权的入口。专用原生协议可保留自身的帮助机制，例如 OpenCLI。
- `read({ operation, args })` 或 `run({ operation, args })` 只接受本组操作，`help` 省略或为 `false` 时执行，省略 `args` 等价于空对象。即使操作无参数，单传 `{ operation }` 也会执行。插件在分发前按原 Schema 校验，不做类型转换。错误入口、未知操作和参数不符返回 `isError: true` 及修正提示，不执行操作。业务结果、调用上下文、取消信号和交付信息沿用原实现。
- 描述应包含可检索的业务词、使用条件和影响范围。完整参数只在查询具体操作时提供。按需列出下一步、游标、版本冲突和重试规则。写入结果不明时先查询实际状态。

### MCP 服务接入

应用入口 `activate(host)` 可选返回 `sharedTools`；正式类型直接列在下方。它独立于 Pi 聊天工具工厂，不捕获某场聊天的工具实例，也不要求先创建聊天或运行模型。宿主按 `<plugin-id>__<name>` 提供带归属的稳定名称、描述、严格对象参数 schema，以及标准文本、图片和可选结构化结果。

插件启用且激活后，符合条件的工具进入设置页候选目录。进程内应用显式返回的 `sharedTools` 同样默认可选，可用 `shareable: false` 排除。宿主不扫描普通业务操作或聊天工具工厂。只有用户在 MCP 服务页勾选并保存且当前可用的工具，才允许已鉴权的外部客户端列出和调用。新增候选不修改已有授权。网关最多保存 256 个已选工具名，聚合工具的子操作不单独占用名额。宿主在调用时再次检查授权和代次，严格校验参数及结果，持有原插件 lease，并传递取消信号；插件应等待后端工作实际结束后再结算取消或关闭。工具不得依赖某场 Moon 聊天的审批或专用 UI；客户端负责自己的逐次审批。工具描述及 annotations 必须如实说明写入影响。

MCP 服务是核心内置功能（在设置中的“对外 MCP 共享”启用与管理），使用官方服务端 SDK 2.3.1 和 Node 适配 2.1.1：统一 `/mcp` 地址，仅监听 `127.0.0.1` 固定可配置端口，校验 Host、Origin 与独立 bearer token。现代协议由 SDK handler 处理；2025 协议沿 SDK 原生 Streamable HTTP 协议会话处理初始化、取消和工具清单变更通知。协议连接仅服务 MCP，不映射 Moon 聊天或浏览器 session。客户端未刷新工具目录时重新连接；缓存旧名称的调用仍会重新授权。

`OpenCLI` 通过 `opencli__help` 提供指南及固定的 list、browser、cli 查询，通过 `opencli__run` 执行命令，参数为 `arguments` 原生 argv 数组，按 OpenCLI 2.0 接口执行。也可向 `opencli__run` 单独传 `{ operation: "connect" }` 连接或启动官方后台，与 `arguments` 互斥。只查状态用 `opencli__status`。外部浏览器调用使用 `browser <command> --session <name>` 和原生 `--tab`；Moon 要求已安装程序提供 `--session` 和 `--profile`，不提供旧版位置参数兼容。Moon 不注入或覆盖外部 session，不增加 context_id 或任务会话 API，不因 MCP 断连或插件停用关闭外部已有页面。Moon 内部 Pi 工具继续自动注入其原生 `--session`；聊天结束时仅释放 Moon 创建的内部会话。任务中心独立分配临时 session，按已核对的连接、原生标签页及落地地址填写，运行结束释放临时页面。仅用于打开的页面留给用户。两条入口共用执行与截图转换，仅从 `{ ok: true, data: "…" }` 读取截图 base64，保存路径回执仍作为文本返回，图片保留原有大小上限。profile 遵从插件配置，全局管理仍在详情。

每个 Agent 使用独立凭据，共用全局工具授权。有效 Token 明文保存在独立的凭据登记表。列表不返回 Token，本机设置页可按身份及凭据标识查看、复制和生成客户端配置。轮换或撤销时移除失效 Token。轮换必须同时匹配当前有效的 actorId 和 credentialId。撤销后不接受新调用，已接受的操作不保证回滚。

日志写入属于宿主共享调用和 MCP 接入边界，设置中的“日志”页提供诊断与工具活动查询。记录开始、成功、失败、拒绝、取消、耗时及服务事件；聚合入口可记录匹配声明的子操作名，其余参数默认只记录字段名/类型/长度，插件可提供明确安全的有界摘要。截断不是通用脱敏保证；不得记录 token、密码、图片 base64、type 文本、eval 脚本、完整 URL、页面正文或原始 stderr。原始业务错误可返回授权调用者，但日志只保存安全类别说明。客户端名为自报、不是认证身份；缺少或格式不允许时显示“未提供”。日志在应用数据 `logs/` 保留14天，最多10000条和8MiB先到为准；落盘故障在服务及日志页明确显示，退出等待必要写入，不覆盖原工具错误。

MCP 服务、远程访问及日志页面属于核心设置，在应用设置中打开。

## 接口与实现状态

正式接口集中在以下源码，权威定义直接阅读源码。

| 内容               | 正式实现                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| Moon Web API 1     | `src/features/plugins/plugin-api.ts`：页面、标签、交付卡与上下文类型。                         |
| 前端注册与资源加载 | `src/features/plugins/plugin-web.ts`：校验贡献、加载独立 ES 模块、释放插件资源。               |
| 宿主容器           | `src/features/plugins/plugin-workspace.tsx`：会话右栏与轮次交付容器；仅宿主接收会话 children。 |
| RPC 与资源         | `backend/plugin-contract.mjs`：管理、业务操作和 `pluginResource` 资源读取。                    |
| 运行加载与注册汇总 | `backend/plugin-host.mjs`：原生 Pi 接入、插件归属、影响信息和代次（新抽象须按模块抽离）。      |
| 项目登记单源实现   | `packages/plugin-sdk/project-registry.mjs`（`@moon/plugin-sdk/project-registry`）：宿主 `backend/project-registry.mjs` 与工作台 `@moon/workbench-shared/project-registry.mjs` 共用同一实现。 |

### 开发来源与发布产物

在 `package.json` 的 `moon` 字段声明稳定 `id`、`apiVersion: 1`，以及需要的 `app`、`pi`、`web`、`configurationSchema`、`defaultConfiguration`、`effects` 和 `contributions`。文件路径相对于包根。`hostRange` 可声明 API 版本约束，如 `^1` 或 `>=1 <2`。可选的 `moon.minHostVersion` 使用 `主版本.次版本.修订号` 声明最低 Moon 产品版本。市场、本地安装、开发关联和重新加载使用相同的版本判断，独立于 Schema、API 与 Web SDK 检查。原生 `moon.pi` 接收 `{ configuration, application, context, scope }`。纯 Pi 插件继续通过现有导入入口登记。

插件市场只接受 `schema: 2` 的发布目录。发布时若上一目录格式不同，重新构建，不复用旧目录坐标。插件包只接受当前入口字段。回退按最后一次发布的类型定位，缺少发布顺序或组合版本不完整时禁止回退。

`pluginChangeBuild` 的 attach、develop、prepare、reload、rebuild 及 `pluginConfigure` 启用手动关联的开发插件时返回构建任务。prepare 仅用于当前仓库会话，要求插件代次和前端代次匹配。按插件 ID 调用 `pluginPackageStatus`，核对 taskId 后读取阶段、脚本、失败摘要和脱敏日志，完成时读取 plugin。运行阶段可用 `pluginPackageCancel` 取消，应用阶段不可取消。断开页面不会中断任务，本机 `pluginList.builds` 提供各插件最近任务，宿主退出后不保留任务记录。

在「插件」开启「开发者模式」，进入「开发者 → 添加本地仓库」登记可信源码，点击「启动开发环境」。Moon 按稳定 ID 匹配已安装且支持热切换的插件，跳过已关联到其他源码的插件。不会自动安装或启用插件。通过 Moon 打开应用时按需构建，重新打开时检查改动。本机插件描述中的 `repositoryMode` 为 `pending` 或 `active`，分别表示等待打开和开发版已加载。开发环境沿用当前数据目录，停止后恢复原版本和关联，业务数据的变更会保留。单插件关联和强制构建在「高级管理」中。

插件依赖以 Manifest 的 `moon.dependencies` 为准，前后端都声明时依赖集合须一致。仓库索引无需重复登记依赖，发布时从 Manifest 生成插件集依赖表。

单包目录直接包含 `package.json`，多包仓库使用 `moon.plugins.json`，其 `packages` 和 `backends` 分别列出插件包与独立后台的相对目录。同一稳定 ID 的前后端呈现为一个选项，用户主动关联受信任的本地源码即允许执行其构建脚本。关联、重载或启用开发版时，Moon 按前后端分别检查构建输入指纹和产物，按需执行 `build:web` 或 `build:app`，纯工作台页面跳过。仓库在 `moon.plugins.json` 的 `buildInputs` 中列出额外共享源码和构建脚本的相对路径。若子包依赖工作区内的包而仓库未声明共享输入，跳过构建缓存。手动重新构建强制执行。失败保留上次可用版本。扫描目录、启动恢复和正式安装不执行源码脚本。登记一次仓库后可多选插件；重新打开关联窗口即可从已登记仓库刷新目录。单端开发可以直接关联子包目录。若最近的上级仓库索引登记了该子包，指纹也包含仓库声明的共享输入，仅执行所选子包的构建脚本。可为关联填入独立数据目录。解除关联后，保留插件 ID 并恢复原发布来源。可用 `app.exe --plugin-safe-mode` 或 `MOON_PLUGIN_SAFE_MODE=1` 跳过开发覆盖，再在详情解除关联。

「已安装」列表常驻启停开关，单个插件可从更多菜单卸载。管理模式只提供多选、排序、置顶和批量操作。卸载正式版会解除开发关联并清理受管构建，保留业务数据、用户配置和源码。卸载工作台前先移除依赖它的插件。

已安装页管理可用的正式版和开发版，市场默认展示未安装的应用，开发者页管理源码关联和构建异常。正式安装、开发关联和运行状态分别记录。开发关联失效时优先保留可用正式版。`baseInstalled` 表示是否有非开发版本，`activeSource` 表示实际使用的来源，`enabled` 与 `state` 表示启用意图和运行状态。原有 `installed` 兼容有效开发构建。

在官方市场单选或多选后确认安装计划，依赖自动去重，基座优先。更新基座时同步处理受影响的已安装应用。失败后仅重试未完成的项目。在「开发者」添加仓库后，按插件关联、重载、切换版本或解绑。切回正式版会保留关联，解绑才会忘记目录。开发期间更新正式版不会覆盖生效中的开发版。工作台应用可使用已启用的正式基座，也可连接自启的开发服务。

`@moon/plugin-sdk/vite` 导出的 `moonPluginWeb({ id, entry, application? })` 生成独立 ESM、作用域 CSS 和开发 SourceMap。React、JSX runtime 与 React DOM 在浏览器中复用宿主实例。Portal 使用 `sdk.portalContainer`，样式通过主题变量继承宿主主题。构建将产物写入 `.moon-builds/<buildId>/`，成功后原子更新 `.moon-ready.json`。编译失败写 `.moon-build-error.json`，原成功标记仍可用。官方插件由[官方插件仓库](https://github.com/ANIAN0/nianagent-plugins)构建和发布。在插件仓库执行 `pnpm install --frozen-lockfile` 和 `pnpm --filter <plugin-pkg> dev:web`。使用私有插件仓库时，可配置 `MOON_OFFICIAL_PLUGINS_READ_TOKEN`，权限限于该仓库的 Contents 读取。本地有完整制品时，可将 `MOON_OFFICIAL_PLUGIN_CACHE` 指向相应绝对目录。

`moon.frontendOnly` 前端包复用当前后台，发布前端和后台分别保存当前与上一构建。声明 `moon.webSdkMinor` 可表达所需的 Web SDK 次版本。

发布目录包含 `package.json`、依赖与资源，构建 ID 由 `moon.buildId` 或 `.moon-ready.json` 声明。可在插件页安装，也可将整个目录复制到数据根下的 `plugin-packages/.inbox/<投递ID>/`，完整复制后添加同级 `<投递ID>.ready.json`。宿主按投递 ID 记录结果，将构建登记到 `releases` 并保留上一版本。相同构建 ID 需要沿用原产物，发布新产物时使用新 ID。

工作台应用通过公共 SDK 的 `emitWorkbenchNotice(host, {pageId, target, revision, message, restored?, resolved?})` 提交桌面提醒。仅允许本插件声明的工作台页面，目标是 1–128 位字母、数字、下划线、点或连字符，版本为正整数，正文最多 180 个字符，禁止包含凭据、原始错误或私人正文。宿主补充插件及页面代次，按插件、页面、目标合并。Windows 后台使用系统通知，前台及系统通知不可用时由 Moon 提供查看与关闭操作。恢复待办时传 `restored: true`，避免系统通知重复打扰。工作台实际定位目标或业务已处理后可用对应版本发送 `resolved: true`。关闭提醒不改变业务状态。业务应用负责恢复待办，宿主仅保留有限的内存队列。

主窗口通过 `desktop_pending` 获取待处理导航和提醒，受理导航后用 `desktop_received` 确认请求 ID。仅恢复界面导航，不自动重放业务写操作。提醒跳转调用 `pluginOpenWorkbenchPage` 时同时传入 `generation` 和 `webGeneration`，由宿主复核版本。

工作台业务操作优先使用同源 `POST /api/{模块}/{操作}`，按契约校验 JSON，返回 `{ value }` 或 `{ error }`。独立运行时复用业务实现和数据格式。系统选目录等桌面能力不可用时提供手动输入等替代入口。

仅调用 Moon 专属能力或兼容旧版插件操作时，使用同源 `POST /api/plugins/{pluginId}/{operation}`。请求体为操作输入，成功时解析 `result.payload` 中的 JSON，失败时读取 `error`。新业务不得依赖此转发路径才能独立运行。开发服务需先在 Moon 中完成连接，断开后宿主收回 RPC 访问权。

### 按需后台、CLI 和本机服务

- 按需进程可以在 `moon` 中设置 `desktopActivation: "host"`，同时在 `moon.capabilities.backend` 声明 `desktop.translation` 或 `desktop.screenPin`。宿主在插件启停时管理对应 Rust 开关和代次。该模式与 `appPolicy` 互斥。省略该字段的制品沿用原有 worker 开关接口。
- 划词扩展使用 `onTranslationRequest(handler, { capturePlan: true })` 时，用户选区完成后先收到不含截图的 `sourceKind: "capturePlan"`。返回 `{captureMode, revision}`，分别用 `text`、`image`、`both` 声明需要本机 OCR 文本、PNG 或两者。宿主按同一请求 ID 回送 `screenshot` 及配置版本，版本已变化时插件应拒绝发送内容。双输入模式下本机 OCR 失败仍提供图片。未声明时宿主提供双输入。显式取消发送同一 ID 的 `cancel`，新请求替换未完成请求，处理器应取消相关网络和进程操作。取消选区不替换之前的请求。
- `screenPin` 执行器在激活时通过 `host.onScreenPinHotkey` 订阅动作。Rust 只通过宿主转发热键，宿主按顺序唤醒执行器并投递原始动作（1–4）。执行器在启动、投递及等待受理期间保活，窗口进程通过 `host.processes.supervise` 托管。无可见窗口、编辑或待完成任务时保存状态并释放进程。结果不明的动作禁止自动重放。
- `desktop.petOverlay` 是独立插件可声明的独占桌面能力。同一实例允许安装多个提供者，同时只启用一个。宿主在启用时取得所有权、注册全局快捷键，在停用时注销并销毁浮窗。插件用 `host.onOverlayAction` 接收事件，不自行开关快捷键。快捷键按顺序唤醒后台，面板和气泡独立回收。该能力使用普通 `appPolicy`，可选随 Moon 启动，按需策略下有受管原生入口时不回收后台。
- 浮窗面板只接收当前提供者 ID 和代次匹配的事件。宿主在订阅及工作台状态变化时发送 `{ operation: "$workbenchModules", running: boolean, modules: string[] }`，模块名取自已启用工作台页面的路径首段。使用 `host.overlayPanel("session.open", { id })` 打开本机会话，宿主确认模块状态并交由系统浏览器处理。使用 `host.overlayPanel("main.open", { route: "project", projectId, cwd })` 定位项目。打开失败时调用拒绝，插件可通过 `host.emit("desktop.error", message)` 提示用户。
- 桌面恢复由插件维护。启用截图贴图能力时，宿主仅检查插件数据目录下的 `desktop-restore.json` 是否存在，存在则投递 `"restore"`。插件自行校验标记并决定是否启动界面，应用负责原子更新标记，无需恢复时删除。宿主不读取业务会话。使用 `desktopActivation: "host"` 的插件可通过 `host.emit("desktop.error", message)` 报告用户需要处理的桌面操作错误，消息为不含凭据的文本，最多显示 500 个字符。

- 按需后台在 `moon.operations` 声明操作的严格输入和输出 schema。在 `activate(host)` 返回的 `operations` 中实现相应 `execute(input, context, signal)`，并提供 `close()`。`host.keepAlive()` 返回释放函数。宿主可跨边界代理 JSON 存储、凭据组、短时进程，以及明确授权的工作区、项目和材料方法。`moon.piTools` 可把操作映射到稳定工具名，工具可以通过 `context.onUpdate()` 报告进度。可独立执行的工具默认进入 MCP 授权目录，专属入口按[对外共享工具与 MCP](#对外共享工具与-mcp)显式排除。
- `moon.cli` 是具名命令表。命令声明 `entry` 与 `runtime`，运行方式支持 `node` 或本机可执行文件 `native`。可设置固定 `args`、`timeoutMs` 和 `forwardArgs`。每次调用携带 `callId`，执行受理后固定构建。通过 `pluginCliStatus` 核对原始回执，丢失进程结果时返回 `unknown`。
- 独立桌面应用用 `moon.cli["open-application"]` 声明可直接打开窗口的原生 CLI，使用固定参数，不允许转发参数。宿主复用插件列表和详情页的打开按钮，仅限本机用户操作。调用仍核对插件代次并保存 CLI 回执。启动命令应尽快退出，用户窗口可独立存活。普通 CLI 继续受进程树管理。开发包在完成标记的 `assets` 中列出生成的入口文件，路径相对该次构建目录，正式包路径相对包根。
- 启用后的独立应用按清单 ID 发布到插件数据目录的 `native-applications.json`。宿主原子维护 `{schemaVersion:1, applications:{[id]:{executable,buildId,version}}}`，仅供本机可信后端读取。停用、卸载和切换时撤下旧入口，正常退出保留最后选择。应用 CLI 应支持 `version --json`，返回 `{schemaVersion:1,command:"version",ok:true,data:{appVersion,protocolVersion,capabilities}}`。工作台使用服务端 `resolveApplication(id)` 发现入口，不扫描插件构建目录，不向浏览器传递可执行路径。应用可独立安装，使用它的工作台模块无需声明强制依赖。
- `moon.services.static.directory` 指向含 `index.html` 的静态输出。启用后从插件详情按需打开，宿主为构建提供独立的回环地址和静态资源缓存。
- 共享 Next standalone 作为 ID 为 `moon-workbench` 的产物发布，`moon.services.workbench` 声明包内 `entry` 和 `protocol: 1`。`buildId` 与 `.next/BUILD_ID` 一致，同时携带 `.next/static`、运行依赖及站点使用的 `public`。数据格式只支持当前版本，发布包声明 `dataSchemaVersion: 4`、`readableDataRange: [4, 4]` 和 `writableDataRange: [4, 4]`，不接受迁移入口。笔记存放于笔记数据目录下的 `v4/workbench.db`，首次使用创建新库，不读取或迁移旧目录。安装、启动和回退都要检查当前库的 `user_version`。笔记、Skill、会话分别启停并共享工作台进程。
- Moon 按已启用应用的工作台页面声明登记依赖，首次使用时才启动服务。托管和已连接的开发工作台通过宿主进程对应的运行快照读取实际生效的数据目录，禁止根据保存的开发关联自行推断。独立运行继续使用环境变量和默认目录。
- 工作台变更期间暂停接收受影响模块的新业务请求。`/api/health` 的 `activeWrites` 统计全局写请求和后台写任务，`moduleWrites` 按工作台模块标识统计。应用重载检查对应模块，停止或切换服务检查全局。后台写任务需登记所属模块，直至任务结束。
- 仓库包含工作台源码时，「启动开发环境」会使用当前数据目录执行仓库 `apps/workbench/dev.mjs`，按 `MOON_MANAGED_DEV_ID` 核对实例，停止、关闭开发者模式或退出时回收托管进程。开发环境仅对当前会话生效。没有该入口的仓库可使用已安装的工作台。
- 在插件仓库运行 `pnpm --filter @moon/workbench dev` 即可独立开发。需要宿主能力时，在 Moon「开发者 → 连接外部工作台」连接 `http://127.0.0.1:19831`。只填写本机地址，实例识别和凭据校验由程序自动完成。数据目录须一致。手动启动的服务在断开连接或退出 Moon 后继续运行。

前端工厂返回 `PluginWebModule`，身份必须使用 `sdk.pluginId`。页面、标签和交付类型必须与清单的 kind/id/version 匹配；不允许重复注册。`connectSession` 只用于无界面的会话订阅，返回同步清理函数，所有异步任务必须响应 signal。

- 独立页面：`pages`，入口来自插件详情。
- 会话标签：`tabs`，kind 为 `session-tab`，通过自己的 `context.openTab(id, payload)` 请求打开。重复打开保留原位置，未传 payload 时保留已有参数。`context.closeTab(id?, resource?)` 只能关闭本插件的标签；省略 id 时关闭当前组件所属标签实例；无所属标签时仅能关闭本插件当前选中的标签。相同标签类型的多资源实例可用 resource 指定，目标有歧义时不关闭。关闭不等于收起宿主面板；收起与标签切换保留已挂载内容，关闭或停用才释放标签资源和 signal。`pi-interaction` 是宿主标准交互保留标识，插件不得注册同名业务标签。
- 资源标签仍使用 `tabs` 注册：可提供 `resourceKey(payload)` 定义资源身份，提供 `title(resource)` 定义标题。此类标签从插件内容或交付卡打开，不在入口页重复展示空预览入口；宿主按插件、标签类型与资源标识去重并恢复，正文通过 `context.resource` 读取已保存身份。`icon`、`description` 仅用于既有右栏入口，不产生新位置。目录、文件预览和变更使用同一宿主标签栏，插件内容不再重复管理第二套文件标签。
- 轮次交付：`deliveries`，kind 为 `delivery`。同轮、同插件、同类型的数据由核心分组，组件接收 delivery 和 deliveries。
- 工具显式交付：返回 `details.moonDelivery = { kind, version, payload, summary }`。payload 是 JSON 字符串，最多 64KiB；summary 是可读摘要，最多 16000 字符。宿主补充插件身份与来源，在 Pi 历史中保留，并在投影中关联真实工具位置与用户轮次。
- 使用 Pi tool_result 钩子形成明确交付时，保留原工具内容及已有 details。失败工具不形成成功交付。

OpenCLI 不提供手动绑定、解绑或目标状态栏。它接入网站命令和通用浏览器操作，按会话提供命名会话，浏览器环境在插件详情配置。

正式契约变化时同步更新本节；README 与 AGENTS.md 只维护入口与阅读要求。

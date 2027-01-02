export const GUIDELINE_GROUPS = [
  { id: "interface", label: "界面设计" },
  { id: "architecture", label: "应用解耦" },
  { id: "runtime", label: "运行与资源" },
  { id: "agent", label: "Agent 工具" },
] as const

export type SpecimenMode = "bad" | "good"

type Guideline = {
  id: string
  group: (typeof GUIDELINE_GROUPS)[number]["id"]
  title: string
  summary: string
  compare: {
    badLabel: string
    goodLabel: string
    badCaption: string
    goodCaption: string
  }
  keywords: readonly string[]
  usage: string
}

export const GUIDELINE_SPECIMENS = [
  {
    id: "single-fact",
    group: "interface",
    title: "同一事实只呈现一次",
    summary: "状态和版本只在最清楚的位置展示。删掉不影响理解和操作的控件。",
    compare: {
      badLabel: "重复提示",
      goodLabel: "单一呈现",
      badCaption: "同一个版本号出现了三次。",
      goodCaption: "试试检查更新或卸载，只有示例版本会变化。",
    },
    keywords: [
      "重复计数 重复显示 冗余 不留无用组件 徽章 软件 程序 安装 更新 升级 卸载",
    ],
    usage: `const { SoftwareControls } = sdk.ui
return <SoftwareControls name="本地工具" version={version}
  onInstall={install} onCheck={checkUpdate}
  update={availableUpdate} uninstall={uninstallAction} />
// 未安装时 version 为 null。更新与卸载传入 { description, onConfirm }，更新另传目标 version。`,
  },
  {
    id: "layout-over-copy",
    group: "interface",
    title: "布局代替说明",
    summary:
      "用分组、对齐与间距表达控件的用途。文字只补充限制、风险和操作后果。",
    compare: {
      badLabel: "堆砌说明",
      goodLabel: "分组对齐",
      badCaption: "说明重复了开关和按钮上的文字。",
      goodCaption: "改动设置后再显示保存与取消。",
    },
    keywords: [
      "边缘齐平 视觉平衡 对齐 留白 层级 表单 设置项 草稿 保存 冲突 取消 说明太多",
    ],
    usage: `const { ConfigurationForm, SettingRow, Switch } = sdk.ui
const id = sdk.React.useId()
return <ConfigurationForm dirty={dirty} saving={saving} error={error}
  conflict={conflict} onSave={save} onCancel={reset}>
  <SettingRow label="桌面通知" htmlFor={id}>
    <Switch id={id} checked={enabled} onCheckedChange={setEnabled} />
  </SettingRow>
</ConfigurationForm>
// 冲突时保留草稿并传入 { message, onReload }，保存成功后再更新基线。`,
  },
  {
    id: "appearance-is-semantics",
    group: "interface",
    title: "外观即语义",
    summary:
      "状态用文字表达，操作用可聚焦的控件。失败时说明原因，并在原处提供恢复操作。",
    compare: {
      badLabel: "状态像按钮",
      goodLabel: "操作可辨",
      badCaption: "运行状态像按钮，重启操作却像普通文字。",
      goodCaption: "试试重启，首次会模拟失败，可在原处重试。",
    },
    keywords: [
      "服务管理 启动 停止 重启 运行状态 反馈 加载 错误 失败 恢复 重试 点击 按钮",
    ],
    usage: `const { ServiceControls, OperationFeedback, Button } = sdk.ui
return <>
<ServiceControls name="本机服务" state={state} pending={pending}
  onStart={start} onStop={stop} onRestart={error ? undefined : restart} />
{error && <OperationFeedback notify={false} title="重启失败" message={error}
  actions={<Button type="button" size="sm" variant="outline" onClick={retry}>重试</Button>} />}
</>`,
  },
  {
    id: "same-level-same-form",
    group: "interface",
    title: "同级即同形",
    summary:
      "同等权重的操作使用相同尺寸和样式。主操作和危险操作才需要额外区分。",
    compare: {
      badLabel: "样式混用",
      goodLabel: "统一操作组",
      badCaption: "三个同级操作看起来有不同的优先级。",
      goodCaption: "选择任一时间范围，查看对应的示例统计。",
    },
    keywords: [
      "像素取整 同行等高 等宽 按钮组 同一行 高度 圆角 尺寸 样式 主次 危险操作",
    ],
    usage: `const { ActionGroup } = sdk.ui
return <ActionGroup label="统计范围" actions={[
  { label: "今天", onClick: showToday },
  { label: "近 7 天", onClick: showWeek },
  { label: "近 30 天", onClick: showMonth },
]} />
// 默认同级。主操作传 { kind: "primary" }，危险操作传 { kind: "danger" }。`,
  },
  {
    id: "plugin-boundary",
    group: "architecture",
    title: "核心只依赖能力",
    summary:
      "核心按能力查找提供方。替换提供相同能力的插件时，核心代码无需变化。",
    compare: {
      badLabel: "指定插件",
      goodLabel: "声明能力",
      badCaption: "绑定 pet-a 后，换成 pet-b 就不可用。",
      goodCaption: "切换提供方，浮窗仍能连接。",
    },
    keywords: ["写死插件 强耦合 更换插件 硬编码 插件 ID 浮窗 接口 宿主"],
    usage: `在插件清单中声明 capabilities.provides，消费端按能力解析提供方。
const { ActionGroup } = sdk.ui
return <ActionGroup label="浮窗提供方" actions={[
  { label: "更换插件", onClick: switchProvider },
]} />`,
  },
  {
    id: "independent-app",
    group: "architecture",
    title: "业务独立运行",
    summary:
      "业务页面和 API 留在工作台或独立服务。Moon 断开时，只停用需要宿主的操作。",
    compare: {
      badLabel: "全部转发",
      goodLabel: "业务直连",
      badCaption: "断开 Moon 后连草稿都无法保存。",
      goodCaption: "开关只影响示例连接，保存与发送均在本页模拟。",
    },
    keywords: [
      "离线 独立运行 官方界面 断开连接 草稿 工作台 Next.js 浏览器 插件职责 应用选型",
    ],
    usage: `已有界面直接打开。保存草稿调用应用自身的 API，只禁用依赖宿主的操作。
const { ActionGroup } = sdk.ui
return <ActionGroup label="文档操作" actions={[
  { label: "保存草稿", onClick: saveDraft },
  { label: "发送到会话", onClick: send, disabled: !connected },
]} />`,
  },
  {
    id: "on-demand",
    group: "runtime",
    title: "按需启动，及时释放",
    summary:
      "首次使用时启动重型服务。关闭时释放专属窗口和监听，共享进程按空闲策略回收。",
    compare: {
      badLabel: "常驻占用",
      goodLabel: "按需释放",
      badCaption: "尚未打开就占用资源，关闭后实例仍在。",
      goodCaption: "反复打开和关闭，专属实例数应回到零。",
    },
    keywords: [
      "用到时再启动 关闭就释放 生命周期 资源回收 浮窗 内存 WebView 冷启动 启动慢 性能 后台",
    ],
    usage: `const { ServiceControls } = sdk.ui
return <ServiceControls name="本地预览" state={state}
  onOpen={open ? undefined : openPreview}
  onStop={open ? closePreview : undefined} />
// onOpen 负责按需启动并打开。关闭时销毁专属实例，外部服务不接管启停。`,
  },
  {
    id: "permissions",
    group: "agent",
    title: "按授权边界拆分，按需展开",
    summary:
      "可一起授权的操作才聚合。已知参数直接调用，按需查询帮助。独立授权的操作不能从其他入口绕过。",
    compare: {
      badLabel: "混合授权",
      goodLabel: "独立授权",
      badCaption: "一旦允许编辑，也同时允许永久删除。",
      goodCaption: "分别授权编辑和删除，按需展开参数。",
    },
    keywords: [
      "权限 MCP 读写分离 按授权边界拆工具 工具按需展开 参数 help 聚合 删除 笔记",
    ],
    usage: `每个授权项独立绑定，实际权限由宿主执行。
const { SettingRow, Switch } = sdk.ui
const id = sdk.React.useId()
return <SettingRow label="永久删除" htmlFor={id}>
  <Switch id={id} checked={allowed} onCheckedChange={setAllowed} />
</SettingRow>
// 聚合工具传 {} 查看目录，传 { operation, help: true } 查询参数，传 { operation, args } 执行。`,
  },
] as const satisfies readonly Guideline[]

export type GuidelineSpecimen = (typeof GUIDELINE_SPECIMENS)[number]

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
}

export const GUIDELINE_SPECIMENS = [
  {
    id: "single-fact",
    title: "同一事实只呈现一次",
    group: "interface",
    summary:
      "同一区域内，状态或数量只在最清楚的位置呈现一次。列表已完整表达的信息，去掉重复的标题、徽章和说明，保留影响判断的内容。",
    compare: {
      badLabel: "重复计数",
      goodLabel: "单一呈现",
      badCaption: "同一数量重复出现 3 次",
      goodCaption: "列表结构直接呈现事实",
    },
    keywords: [
      "重复显示 数量重复 信息重复 同样的内容 重复提示 重复文案",
      "重复 啰嗦 信息太多",
      "计数",
      "徽章",
      "重复",
      "事实",
      "去重",
    ],
  },
  {
    id: "layout-over-copy",
    title: "布局代替说明",
    group: "interface",
    summary:
      "用分组、间距与层级表达控件用途。删去重复控件名称的解释，保留操作后果、限制和风险提示。",
    compare: {
      badLabel: "堆砌说明",
      goodLabel: "布局自解释",
      badCaption: "解释文案盖过控件本身",
      goodCaption: "留白与标题直接达意",
    },
    keywords: [
      "说明太多 文案太多 字太多 多余说明 解释太多 页面拥挤",
      "太挤 文字太多 看不懂",
      "副文案",
      "说明",
      "描述",
      "留白",
      "层级",
    ],
  },
  {
    id: "earn-its-keep",
    title: "不留无用组件",
    group: "interface",
    summary:
      "试着移除一个组件。如果用户仍能看懂信息、完成操作，且没有增加步骤，就删掉它。",
    compare: {
      badLabel: "保留无用组件",
      goodLabel: "只留有用组件",
      badCaption: "跳转栏对当前使用没有任何帮助",
      goodCaption: "移除无助益组件 · 只留有用部分",
    },
    keywords: [
      "组件太多 没用的按钮 多余控件 页面太乱",
      "多余 花哨 杂乱",
      "无用",
      "多余",
      "助益",
      "帮助",
      "精简",
      "克制",
      "移除",
      "组件",
    ],
  },
  {
    id: "appearance-is-semantics",
    title: "外观即语义",
    group: "interface",
    summary:
      "静态状态用文字或指示标识。操作使用能点击和键盘触发的真实控件，并在触发后给出反馈。",
    compare: {
      badLabel: "外观错配",
      goodLabel: "语义一致",
      badCaption: "静态文本套按钮框 · 操作藏成纯文本",
      goodCaption: "状态即指示 · 操作即按钮",
    },
    keywords: [
      "按钮点不了 看不出可以点击 像按钮不能点 能不能点击",
      "不知道能不能点 看不出能点",
      "按钮",
      "状态",
      "语义",
      "可点击",
      "控件",
    ],
  },
  {
    id: "same-level-same-form",
    title: "同级即同形",
    group: "interface",
    summary:
      "同一层级、同等权重的操作保持一致的尺寸、圆角与视觉变体，不混用多种形态。",
    compare: {
      badLabel: "形态混用",
      goodLabel: "同级统一",
      badCaption: "3 个同级操作用了 3 种形态",
      goodCaption: "统一高度、圆角与层级",
    },
    keywords: [
      "按钮大小不一致 按钮样式不一致 圆角不一致 按钮不统一",
      "风格不统一 不一致",
      "同级",
      "同形",
      "按钮组",
      "工具栏",
      "一致性",
    ],
  },
  {
    id: "pixel-rounding",
    title: "像素取整",
    group: "interface",
    summary:
      "固定尺寸与间距优先使用统一的整数像素规格，避免无意的小数偏移。保留响应式布局计算和必要的图标光学微调。",
    compare: {
      badLabel: "零散小数",
      goodLabel: "整数节奏",
      badCaption: "27.5px 高度 · 5.5px 间距",
      goodCaption: "28px 高度 · 8px 间距",
    },
    keywords: [
      "边缘发虚 小数像素 尺寸不整齐",
      "模糊 发虚",
      "像素",
      "取整",
      "间距",
      "高度",
      "尺寸",
    ],
  },
  {
    id: "same-row-height",
    title: "同行等高",
    group: "interface",
    summary:
      "并排出现的输入框、选择器与按钮保持同一高度，让整行上下边界干净利落。",
    compare: {
      badLabel: "高低参差",
      goodLabel: "同行等高",
      badCaption: "36px / 30px / 26px 混排",
      goodCaption: "整行统一 32px 等高",
    },
    keywords: [
      "按钮没对齐 输入框和按钮不齐 高度不一致 按钮高低不一",
      "高低不齐 参差",
      "等高",
      "同行",
      "输入框",
      "工具栏",
      "高度",
    ],
  },
  {
    id: "edge-alignment",
    title: "边缘齐平",
    group: "interface",
    summary:
      "页头标题、卡片外缘与底部操作共享同一组左右基准线，消除多余缩进与探出。",
    compare: {
      badLabel: "边界错位",
      goodLabel: "基准齐平",
      badCaption: "左缘偏移 6px · 右缘探出 8px",
      goodCaption: "左右边界落于同一基准线",
    },
    keywords: [
      "按钮没对齐 左右不齐 边距不一致 缩进不一致",
      "没对齐 错位",
      "对齐",
      "边缘",
      "基准线",
      "齐平",
      "缩进",
    ],
  },
  {
    id: "visual-balance",
    title: "视觉平衡",
    group: "interface",
    summary:
      "几何对齐是起点而非终点，针对不对称图形做光学微调，最终以视觉重心平衡为准。",
    compare: {
      badLabel: "几何居中",
      goodLabel: "光学居中",
      badCaption: "外框居中 · 视觉重心偏左",
      goodCaption: "光学右移 +1.5px · 重心居中",
    },
    keywords: [
      "图标不居中 图标偏了 看起来不居中",
      "看着歪 偏心",
      "光学",
      "视觉",
      "平衡",
      "居中",
      "微调",
    ],
  },
  {
    id: "plugin-boundary",
    group: "architecture",
    title: "核心只依赖能力",
    summary:
      "核心按通用能力契约发现和调用插件，避免写死业务插件 ID。替换一个提供相同能力的插件时，核心代码应保持不变。",
    compare: {
      badLabel: "指定插件",
      goodLabel: "声明能力",
      badCaption: "更换插件后，核心仍在查找旧 ID。",
      goodCaption: "两个插件都能提供浮窗，切换时只需更换提供方。",
    },
    keywords: [
      "更换插件要改主程序 插件绑死 写死插件 强耦合",
      "换插件要改核心 耦合 浮窗 硬编码 插件 ID 核心宿主 接口 应用解耦设计",
    ],
  },
  {
    id: "independent-app",
    group: "architecture",
    title: "业务独立运行",
    summary:
      "把页面和业务 API 留在工作台或独立服务，插件负责接入与配置。断开 Moon 后，只有依赖宿主的操作应当停用。",
    compare: {
      badLabel: "全部转发",
      goodLabel: "业务直连",
      badCaption: "保存也经过宿主，断开后连草稿都写不了。",
      goodCaption: "工作台自行保存草稿，发送到会话才需要 Moon。",
    },
    keywords: [
      "插件不能独立运行 Moon关闭后不能用 断开后不能保存 离开宿主",
      "离线 打不开 断连 宿主 工作台 Next.js 浏览器 插件职责与应用选型 服务连接",
    ],
  },
  {
    id: "on-demand",
    group: "runtime",
    title: "用到时再启动",
    summary:
      "先让主窗口可输入。把重型服务移出启动路径，在首次请求时启动，空闲后按策略回收。需要常驻的系统监听交给轻量原生钩子。",
    compare: {
      badLabel: "启动时加载",
      goodLabel: "首次使用",
      badCaption: "只想打开对话，也要等工作台就绪。",
      goodCaption: "对话先就绪，打开笔记时再启动工作台。",
    },
    keywords: [
      "启动太慢 打开很慢 启动卡顿 首屏慢 启动加载太多",
      "启动慢 卡顿 冷启动 进程后台 性能铁律 资源分级 Rust Node 运行策略 项目约定",
    ],
  },
  {
    id: "release",
    group: "runtime",
    title: "关闭就释放",
    summary:
      "关闭独立浮窗时销毁它的 WebView，解除专属监听。反复打开再关闭，存活实例数应回到起点。",
    compare: {
      badLabel: "仅隐藏",
      goodLabel: "销毁实例",
      badCaption: "每次重新打开都会多留一个实例。",
      goodCaption: "关闭后实例释放，再次打开只创建一个。",
    },
    keywords: [
      "内存不释放 内存没有释放 内存没有下降 窗口关了还在运行 关闭后内存不降",
      "越用越慢 内存泄漏 桌宠 生命周期 停用 原生桌面交互 进程残留 资源回收",
    ],
  },
  {
    id: "discovery",
    group: "agent",
    title: "工具按需展开",
    summary:
      "先划分授权范围，只聚合可一起授权的操作。入口简述用途，详细参数按需查 help。已知操作可直接调用，无需先查帮助。",
    compare: {
      badLabel: "全部展开",
      goodLabel: "按需查询",
      badCaption: "读取一篇笔记，也会带上版本和评论的参数。",
      goodCaption: "已知参数可直接读取，需要时才通过 help 查询 read_document。",
    },
    keywords: [
      "MCP工具太多 工具占用上下文 参数太多 消耗token 上下文太长",
      "工具太多 平铺 上下文 太长 不会用 MCP 懒加载 渐进发现 指引 命令",
    ],
  },
  {
    id: "permissions",
    group: "agent",
    title: "按授权边界拆工具",
    summary:
      "授权一个工具就允许调用其中的全部操作。读取、写入、删除或不同资源需要分别授权时，拆成独立工具，确保其他入口不能绕过限制。",
    compare: {
      badLabel: "合并授权",
      goodLabel: "独立授权",
      badCaption: "一个开关授权整个入口，新建、编辑和永久删除一起生效。",
      goodCaption: "授权 run 可新建和编辑，永久删除由另一个工具单独授权。",
    },
    keywords: [
      "不允许删除 禁止删除 只允许创建 单独授权 权限太大 读写分离",
      "权限太大 越权 安全 误删 共享工具 MCP Memos 只读 写入",
    ],
  },
] as const satisfies readonly Guideline[]

export type GuidelineSpecimen = (typeof GUIDELINE_SPECIMENS)[number]

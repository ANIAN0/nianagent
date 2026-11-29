export type GuidelineGroupId = "single-fact" | "semantic-form" | "optical-align"

export type SpecimenMode = "bad" | "good"

export type GuidelineGroup = {
  id: GuidelineGroupId
  label: string
  principle: string
}

export type GuidelineSpecimen = {
  id:
    | "single-fact"
    | "layout-over-copy"
    | "appearance-is-semantics"
    | "same-level-same-form"
    | "pixel-rounding"
    | "same-row-height"
    | "edge-alignment"
    | "visual-balance"
  title: string
  group: GuidelineGroupId
  summary: string
  prompt: string
  compare: {
    badLabel: string
    goodLabel: string
    badCaption: string
    goodCaption: string
  }
  keywords: string[]
}

export const GUIDELINE_GROUPS: readonly GuidelineGroup[] = [
  {
    id: "single-fact",
    label: "单一事实",
    principle: "同一事实只呈现一次，让布局代替多余的计数与说明。",
  },
  {
    id: "semantic-form",
    label: "语义同形",
    principle: "外观即语义，同级即同形；控件长什么样，就必须是什么。",
  },
  {
    id: "optical-align",
    label: "对齐平衡",
    principle: "像素取整、同行等高、边缘齐平，最终以视觉平衡为准。",
  },
] as const

export const GUIDELINE_SPECIMENS: readonly GuidelineSpecimen[] = [
  {
    id: "single-fact",
    title: "同一事实只呈现一次",
    group: "single-fact",
    summary:
      "同一状态或数量不要在标题、徽章与副文案中反复复述，直接呈现内容本身。",
    prompt:
      "同一事实只呈现一次，删掉标题旁的重复计数徽章和复述数量的副文案，让列表本身表达当前状态。",
    compare: {
      badLabel: "重复计数",
      goodLabel: "单一呈现",
      badCaption: "同一数量重复出现 3 次",
      goodCaption: "列表结构直接呈现事实",
    },
    keywords: ["计数", "徽章", "重复", "事实", "去重"],
  },
  {
    id: "layout-over-copy",
    title: "布局代替说明",
    group: "single-fact",
    summary:
      "用分组、间距与层级表达控件用途，移除显而易见的二级解释文案。",
    prompt:
      "去掉设置项下方显而易见的二级说明文案，用清晰的标题命名与留白层级让布局自行解释。",
    compare: {
      badLabel: "堆砌说明",
      goodLabel: "布局自解释",
      badCaption: "解释文案盖过控件本身",
      goodCaption: "留白与标题直接达意",
    },
    keywords: ["副文案", "说明", "描述", "留白", "层级"],
  },
  {
    id: "appearance-is-semantics",
    title: "外观即语义",
    group: "semantic-form",
    summary:
      "控件长什么样，就必须是什么；静态状态不套按钮壳，可点操作不伪装成纯文本。",
    prompt:
      "保持外观即语义：把不可点击的状态徽章改回静态指示，把可点击操作改成明确的按钮控件。",
    compare: {
      badLabel: "外观错配",
      goodLabel: "语义一致",
      badCaption: "静态文本套按钮框 · 操作藏成纯文本",
      goodCaption: "状态即指示 · 操作即按钮",
    },
    keywords: ["按钮", "状态", "语义", "可点击", "控件"],
  },
  {
    id: "same-level-same-form",
    title: "同级即同形",
    group: "semantic-form",
    summary:
      "同一层级、同等权重的操作保持一致的尺寸、圆角与视觉变体，不混用多种形态。",
    prompt:
      "统一这组同级操作的控件形态、高度、圆角和视觉权重，避免把主按钮、描边和文本链接混排在同一层级。",
    compare: {
      badLabel: "形态混用",
      goodLabel: "同级统一",
      badCaption: "3 个同级操作用了 3 种形态",
      goodCaption: "统一高度、圆角与层级",
    },
    keywords: ["同级", "同形", "按钮组", "工具栏", "一致性"],
  },
  {
    id: "pixel-rounding",
    title: "像素取整",
    group: "optical-align",
    summary:
      "高度、内边距与间距落到整数像素节奏，避免小数像素导致的边缘发虚与隐性错位。",
    prompt:
      "把控件高度、图标尺寸和间距统一取整到清晰的像素节奏（如 28px / 8px / 16px），消除零散小数。",
    compare: {
      badLabel: "零散小数",
      goodLabel: "整数节奏",
      badCaption: "27.5px 高度 · 5.5px 间距",
      goodCaption: "28px 高度 · 8px 间距",
    },
    keywords: ["像素", "取整", "间距", "高度", "尺寸"],
  },
  {
    id: "same-row-height",
    title: "同行等高",
    group: "optical-align",
    summary:
      "并排出现的输入框、选择器与按钮保持同一高度，让整行上下边界干净利落。",
    prompt:
      "把同一行的输入框、下拉选择器和操作按钮统一到相同高度（如 32px），消除横向参差。",
    compare: {
      badLabel: "高低参差",
      goodLabel: "同行等高",
      badCaption: "36px / 30px / 26px 混排",
      goodCaption: "整行统一 32px 等高",
    },
    keywords: ["等高", "同行", "输入框", "工具栏", "高度"],
  },
  {
    id: "edge-alignment",
    title: "边缘齐平",
    group: "optical-align",
    summary:
      "页头标题、卡片外缘与底部操作共享同一组左右基准线，消除多余缩进与探出。",
    prompt:
      "让标题、正文容器与操作区严格对齐到同一组左右基准线，消除多余的内缩或探出。",
    compare: {
      badLabel: "边界错位",
      goodLabel: "基准齐平",
      badCaption: "左缘偏移 6px · 右缘探出 8px",
      goodCaption: "左右边界落于同一基准线",
    },
    keywords: ["对齐", "边缘", "基准线", "齐平", "缩进"],
  },
  {
    id: "visual-balance",
    title: "视觉平衡",
    group: "optical-align",
    summary:
      "几何对齐是起点而非终点，针对不对称图形做光学微调，最终以视觉重心平衡为准。",
    prompt:
      "不要只按外框几何居中，针对三角形、圆角等不对称图形做 1–2px 的光学微调，以人眼视觉平衡为准。",
    compare: {
      badLabel: "几何居中",
      goodLabel: "光学居中",
      badCaption: "外框居中 · 视觉重心偏左",
      goodCaption: "光学右移 +1.5px · 重心居中",
    },
    keywords: ["光学", "视觉", "平衡", "居中", "微调"],
  },
] as const

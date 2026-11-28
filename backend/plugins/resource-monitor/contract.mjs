const integer = {
  type: "integer",
  minimum: -1,
  maximum: Number.MAX_SAFE_INTEGER,
}
const sample = {
  type: "object",
  properties: { fps: integer, heap: integer, resources: integer },
  required: ["fps", "heap", "resources"],
  additionalProperties: false,
}

const output = {
  type: "object",
  properties: { value: { type: "boolean" } },
  required: ["value"],
  additionalProperties: false,
}
export const monitorOperations = {
  frontend: {
    title: "更新浮窗中的主窗口性能",
    input: sample,
    output,
    documentationOutput: output,
    module: "资源监视器",
    remote: false,
    effect: "仅向当前浮窗写入本次采样。",
    example: { fps: 60, heap: 10485760, resources: 42 },
    condition:
      "Windows 桌面插件已启用。fps 为帧率，heap 为 JS 堆字节数，resources 为资源时间条目数；-1 表示不可用。",
    errors: "样本无效、代次过期、插件停用或浮窗退出。",
  },
}
export const monitorModule = {
  source: "backend/plugins/resource-monitor/host.mjs",
  storage: "仅进程内存",
  responsibility: "管理桌面浮窗，接收主窗口的按需性能采样。",
}

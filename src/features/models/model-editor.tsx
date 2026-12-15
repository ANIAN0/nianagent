import { useEffect, useRef, useState } from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldError,
  FieldDescription,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { SettingsConfirmDialog } from "@/components/operations/settings-confirmation"
import { thinkingLevels, thinkingNames } from "./model-types"
import { modelErrors, type ModelDefinition, type ModelApi } from "./model-types"

export function ModelEditor({
  initial,
  originalId,
  existing,
  connectionName,
  onSave,
  onClose,
}: {
  initial: ModelDefinition
  originalId?: string
  existing: ModelDefinition[]
  connectionName: string
  onSave: (value: ModelDefinition) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<ModelDefinition>(() =>
    originalId
      ? initial
      : {
          ...initial,
          reasoning: initial.reasoning ?? false,
          input: initial.input.length ? initial.input : ["text"],
          contextWindow: initial.contextWindow ?? 128000,
          maxTokens: initial.maxTokens ?? 8192,
        }
  )
  const [attempted, setAttempted] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const errors = attempted ? modelErrors(draft, existing, originalId) : {}
  const hasAdvancedError = Boolean(
    errors.input || errors.contextWindow || errors.maxTokens
  )
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft)
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])
  const change = (patch: Partial<ModelDefinition>) =>
    setDraft((value) => ({ ...value, ...patch }))
  const close = () => (dirty ? setConfirm(true) : onClose())
  function submit() {
    setAttempted(true)
    const nextErrors = modelErrors(draft, existing, originalId)
    if (Object.keys(nextErrors).length) {
      if (
        nextErrors.input ||
        nextErrors.contextWindow ||
        nextErrors.maxTokens
      ) {
        setAdvancedOpen(true)
      }
      requestAnimationFrame(() =>
        form.current
          ?.querySelector<HTMLElement>(
            '[aria-invalid="true"], [data-invalid="true"] button'
          )
          ?.focus()
      )
      return
    }
    onSave({ ...draft, id: draft.id.trim(), name: draft.name.trim() })
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DialogContent className="model-dialog sm:max-w-[680px]">
          <DialogHeader>
            <DialogTitle>
              {originalId ? "编辑模型" : "手工添加模型"}
            </DialogTitle>
            <DialogDescription>
              {connectionName || "新连接"} · 修改先加入草稿，保存连接后生效。
            </DialogDescription>
          </DialogHeader>
          <form
            ref={form}
            id="model-definition-form"
            className="model-dialog-scroll"
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <FieldGroup className="gap-4">
              <Field data-invalid={!!errors.id}>
                <FieldLabel htmlFor="model-id">模型 ID</FieldLabel>
                <Input
                  id="model-id"
                  autoFocus
                  value={draft.id}
                  aria-invalid={!!errors.id}
                  onChange={(e) => change({ id: e.target.value })}
                />
                {errors.id ? (
                  <FieldError>{errors.id}</FieldError>
                ) : (
                  <FieldDescription>
                    服务请求使用的标识，例如 gpt-4.1。
                  </FieldDescription>
                )}
              </Field>
              <Field data-invalid={!!errors.name}>
                <FieldLabel htmlFor="model-name">显示名称</FieldLabel>
                <Input
                  id="model-name"
                  value={draft.name}
                  aria-invalid={!!errors.name}
                  onChange={(e) => change({ name: e.target.value })}
                />
                {errors.name && <FieldError>{errors.name}</FieldError>}
              </Field>
              <Field data-invalid={!!errors.api}>
                <FieldLabel>接口方式</FieldLabel>
                <Select
                  value={draft.api}
                  onValueChange={(value) =>
                    change({
                      api: value as ModelApi,
                      ...(value !== "openai-completions"
                        ? { compat: undefined }
                        : {}),
                    })
                  }
                >
                  <SelectTrigger
                    aria-label="模型接口方式"
                    aria-invalid={!!errors.api}
                    className="w-full"
                  >
                    <SelectValue placeholder="选择接口" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="openai-responses">
                        OpenAI Responses
                      </SelectItem>
                      <SelectItem value="openai-completions">
                        Chat Completions
                      </SelectItem>
                      <SelectItem value="anthropic-messages">
                        Anthropic Messages
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {errors.api && <FieldError>{errors.api}</FieldError>}
              </Field>
              {draft.api === "openai-completions" && (
                <Field>
                  <FieldLabel htmlFor="model-instruction-role">
                    系统说明角色
                  </FieldLabel>
                  <Select
                    value={
                      draft.compat?.supportsDeveloperRole === undefined
                        ? "auto"
                        : draft.compat.supportsDeveloperRole
                          ? "developer"
                          : "system"
                    }
                    onValueChange={(value) =>
                      change({
                        compat:
                          value === "auto"
                            ? undefined
                            : { supportsDeveloperRole: value === "developer" },
                      })
                    }
                  >
                    <SelectTrigger
                      id="model-instruction-role"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="auto">自动（Pi 默认）</SelectItem>
                        <SelectItem value="system">仅 system</SelectItem>
                        <SelectItem value="developer">
                          支持 developer（思考模型）
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <FieldDescription>
                    不支持 developer 角色的服务选择 system；未设置时由 Pi 判断。
                    {draft.reasoning === false && "非思考模型仍使用 system。"}
                  </FieldDescription>
                </Field>
              )}
              <FieldSet data-invalid={!!errors.reasoning}>
                <FieldLegend variant="label">思考能力</FieldLegend>
                <RadioGroup
                  aria-label="思考能力"
                  aria-invalid={!!errors.reasoning}
                  className="model-radio"
                  value={
                    draft.reasoning === undefined
                      ? ""
                      : draft.reasoning
                        ? "yes"
                        : "no"
                  }
                  onValueChange={(value) =>
                    change({ reasoning: value === "yes" })
                  }
                >
                  <Field orientation="horizontal" className="w-auto">
                    <RadioGroupItem id="model-reasoning-yes" value="yes" />
                    <FieldLabel
                      htmlFor="model-reasoning-yes"
                      className="font-normal"
                    >
                      支持思考
                    </FieldLabel>
                  </Field>
                  <Field orientation="horizontal" className="w-auto">
                    <RadioGroupItem id="model-reasoning-no" value="no" />
                    <FieldLabel
                      htmlFor="model-reasoning-no"
                      className="font-normal"
                    >
                      不支持思考
                    </FieldLabel>
                  </Field>
                </RadioGroup>
                {errors.reasoning && (
                  <FieldError>{errors.reasoning}</FieldError>
                )}
              </FieldSet>
              {draft.reasoning && (
                <FieldSet>
                  <FieldLegend variant="label">支持的思考等级</FieldLegend>
                  <div className="flex flex-wrap gap-3">
                    {(
                      Object.keys(
                        thinkingNames
                      ) as (keyof typeof thinkingNames)[]
                    ).map((level) => (
                      <Field
                        key={level}
                        orientation="horizontal"
                        className="w-auto"
                      >
                        <Checkbox
                          id={`model-thinking-${level}`}
                          checked={thinkingLevels(draft).includes(level)}
                          onCheckedChange={(checked) =>
                            change({
                              thinkingLevelMap: {
                                ...draft.thinkingLevelMap,
                                [level]: checked ? level : null,
                              },
                            })
                          }
                        />
                        <FieldLabel
                          htmlFor={`model-thinking-${level}`}
                          className="font-normal"
                        >
                          {thinkingNames[level]}
                        </FieldLabel>
                      </Field>
                    ))}
                  </div>
                  <FieldDescription>
                    来自 Pi 的参考能力；可按当前服务实际支持范围调整。
                  </FieldDescription>
                </FieldSet>
              )}
              <Collapsible
                open={advancedOpen || hasAdvancedError}
                onOpenChange={setAdvancedOpen}
              >
                <CollapsibleTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="-ml-2 gap-1.5 text-muted-foreground"
                    >
                      高级参数（默认 128K 上下文 / 8K 输出）
                      <ChevronDown
                        data-icon="inline-end"
                        className={cn(
                          "transition-transform",
                          (advancedOpen || hasAdvancedError) && "rotate-180"
                        )}
                      />
                    </Button>
                  }
                />
                <CollapsibleContent className="flex flex-col gap-4 pt-3">
                  <FieldSet data-invalid={!!errors.input}>
                    <FieldLegend variant="label">输入能力</FieldLegend>
                    <div className="model-radio">
                      {(["text", "image"] as const).map((kind) => (
                        <Field
                          key={kind}
                          orientation="horizontal"
                          className="w-auto"
                        >
                          <Checkbox
                            id={`model-input-${kind}`}
                            checked={draft.input.includes(kind)}
                            onCheckedChange={(checked) =>
                              change({
                                input: checked
                                  ? [...draft.input, kind]
                                  : draft.input.filter(
                                      (value) => value !== kind
                                    ),
                              })
                            }
                          />
                          <FieldLabel
                            htmlFor={`model-input-${kind}`}
                            className="font-normal"
                          >
                            {kind === "text" ? "文本" : "图像"}
                          </FieldLabel>
                        </Field>
                      ))}
                    </div>
                    {errors.input && <FieldError>{errors.input}</FieldError>}
                  </FieldSet>
                  <FieldGroup className="model-field-grid">
                    {(
                      [
                        ["contextWindow", "上下文上限（tokens）"],
                        ["maxTokens", "最大输出（tokens）"],
                      ] as const
                    ).map(([key, label]) => (
                      <Field key={key} data-invalid={!!errors[key]}>
                        <FieldLabel htmlFor={`model-${key}`}>
                          {label}
                        </FieldLabel>
                        <Input
                          id={`model-${key}`}
                          type="number"
                          min={1}
                          step={1}
                          value={draft[key] ?? ""}
                          aria-invalid={!!errors[key]}
                          onChange={(e) =>
                            change({
                              [key]: e.target.value
                                ? Number(e.target.value)
                                : undefined,
                            })
                          }
                        />
                        {errors[key] && <FieldError>{errors[key]}</FieldError>}
                      </Field>
                    ))}
                  </FieldGroup>
                </CollapsibleContent>
              </Collapsible>
            </FieldGroup>
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={close}>
              取消
            </Button>
            <Button
              type="submit"
              form="model-definition-form"
              disabled={!dirty}
            >
              加入连接草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SettingsConfirmDialog
        value={
          confirm
            ? {
                title: "放弃模型修改？",
                description: "当前模型尚未加入连接草稿。",
                label: "放弃更改",
                destructive: true,
                action: onClose,
              }
            : undefined
        }
        onCancel={() => setConfirm(false)}
        onConfirm={onClose}
      />
    </>
  )
}

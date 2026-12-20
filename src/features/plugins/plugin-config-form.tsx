import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

type Schema = {
  type?: string
  title?: string
  description?: string
  default?: unknown
  enum?: unknown[]
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean | Schema
  items?: Schema
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function readPluginConfiguration(
  schemaText: string,
  configurationText: string
) {
  const schema = JSON.parse(schemaText) as Schema
  const configuration: unknown = JSON.parse(configurationText)
  if (schema?.type !== "object" || !isObject(configuration))
    throw new Error("插件配置格式无法识别，请检查插件安装。")
  return { schema, configuration }
}

function jsonValue(text: string) {
  try {
    return { valid: true as const, value: JSON.parse(text) as unknown }
  } catch {
    return { valid: false as const }
  }
}

export function pluginConfigurationErrors(
  schema: Schema,
  values: Record<string, unknown>,
  jsonText: Record<string, string> = {}
) {
  const errors: string[] = []
  const check = (field: Schema, value: unknown, label: string) => {
    if (
      field.enum &&
      !field.enum.some(
        (option) => JSON.stringify(option) === JSON.stringify(value)
      )
    )
      errors.push(`请选择「${label}」的有效值。`)
    switch (field.type) {
      case "string":
        if (
          typeof value !== "string" ||
          value.length < (field.minLength ?? 0) ||
          value.length > (field.maxLength ?? Infinity)
        )
          errors.push(`「${label}」不符合文本要求。`)
        break
      case "number":
      case "integer":
        if (
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          (field.type === "integer" && !Number.isInteger(value)) ||
          value < (field.minimum ?? -Infinity) ||
          value > (field.maximum ?? Infinity)
        ) {
          const { minimum, maximum } = field
          const range =
            minimum !== undefined && maximum !== undefined
              ? ` ${minimum} 到 ${maximum} 之间的`
              : minimum !== undefined
                ? `不小于 ${minimum} 的`
                : maximum !== undefined
                  ? `不大于 ${maximum} 的`
                  : ""
          const kind = field.type === "integer" ? "整数" : "数字"
          errors.push(`「${label}」须为${range}${kind}。`)
        }
        break
      case "boolean":
        if (typeof value !== "boolean") errors.push(`「${label}」需要开关值。`)
        break
      case "array":
        if (!Array.isArray(value)) errors.push(`「${label}」需要 JSON 数组。`)
        else if (field.items) {
          const item = field.items
          value.forEach((entry, index) =>
            check(item, entry, `${label}[${index + 1}]`)
          )
        }
        break
      case "object":
        if (!isObject(value)) {
          errors.push(`「${label}」需要 JSON 对象。`)
          break
        }
        for (const name of field.required ?? []) {
          if (!Object.hasOwn(value, name))
            errors.push(
              `请填写「${label} · ${field.properties?.[name]?.title ?? name}」。`
            )
        }
        for (const [name, entry] of Object.entries(value)) {
          const child = field.properties?.[name] ?? field.additionalProperties
          if (child === false)
            errors.push(`「${label}」包含未声明的字段「${name}」。`)
          else if (typeof child === "object")
            check(child, entry, `${label} · ${child.title ?? name}`)
        }
        break
    }
  }
  for (const [name, text] of Object.entries(jsonText)) {
    if (!jsonValue(text).valid)
      errors.push(
        `「${schema.properties?.[name]?.title ?? name}」包含无效的 JSON。`
      )
  }
  check(schema, values, "插件配置")
  return errors
}

export function PluginConfigForm({
  id,
  schema,
  values,
  jsonText,
  disabled,
  onChange,
}: {
  id: string
  schema: Schema
  values: Record<string, unknown>
  jsonText: Record<string, string>
  disabled: boolean
  onChange(
    values: Record<string, unknown>,
    jsonText: Record<string, string>
  ): void
}) {
  const edit = (name: string, value: unknown, text?: string) => {
    const next = { ...values, [name]: value }
    if (value === undefined) delete next[name]
    const raw = { ...jsonText, [name]: text ?? "" }
    if (text === undefined) delete raw[name]
    onChange(next, raw)
  }
  return (
    <FieldGroup className="gap-4">
      {Object.entries(schema.properties ?? {}).map(([name, field]) => {
        const inputId = `${id}-${name}`
        const required = schema.required?.includes(name)
        const value = values[name]
        const isSwitch = field.type === "boolean" && !field.enum
        // Required keys can still accept an empty string or a false switch.
        const acceptsBlank =
          field.type === "string" && !field.enum && !field.minLength
        const markRequired =
          required && (value === undefined || (!isSwitch && !acceptsBlank))
        const label = `${field.title ?? name}${markRequired ? " *" : ""}`
        const ordinary = ["string", "number", "integer"].includes(
          field.type ?? ""
        )
        const options = field.enum
        const selected = options?.findIndex(
          (option) => JSON.stringify(option) === JSON.stringify(value)
        )
        const raw = Object.hasOwn(jsonText, name) ? jsonText[name] : undefined
        const invalidJson = raw !== undefined && !jsonValue(raw).valid
        return (
          <Field
            key={name}
            orientation={isSwitch ? "horizontal" : "vertical"}
            className={
              isSwitch ? "items-center justify-between gap-4" : undefined
            }
            data-disabled={disabled}
            data-invalid={invalidJson || undefined}
          >
            <FieldContent>
              <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
              {field.description && (
                <FieldDescription>{field.description}</FieldDescription>
              )}
            </FieldContent>
            {options ? (
              <Select
                value={
                  selected === undefined || selected < 0
                    ? null
                    : String(selected)
                }
                disabled={disabled}
                onValueChange={(index) =>
                  edit(
                    name,
                    index === null || index === "unset"
                      ? undefined
                      : options[Number(index)]
                  )
                }
              >
                <SelectTrigger id={inputId} className="min-w-44">
                  <SelectValue placeholder="请选择">
                    {selected !== undefined && selected >= 0
                      ? typeof value === "string"
                        ? value
                        : JSON.stringify(value)
                      : "请选择"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {!required && <SelectItem value="unset">未设置</SelectItem>}
                    {options.map((option, index) => (
                      <SelectItem key={index} value={String(index)}>
                        {typeof option === "string"
                          ? option
                          : JSON.stringify(option)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            ) : isSwitch ? (
              <Switch
                id={inputId}
                checked={value === true}
                disabled={disabled}
                onCheckedChange={(next) => edit(name, next)}
              />
            ) : ordinary ? (
              <Input
                id={inputId}
                variant="compact"
                type={field.type === "string" ? "text" : "number"}
                min={field.minimum}
                max={field.maximum}
                step={field.type === "integer" ? 1 : "any"}
                maxLength={field.maxLength}
                placeholder={
                  field.default === undefined
                    ? undefined
                    : String(field.default)
                }
                value={String(value ?? "")}
                disabled={disabled}
                onChange={(event) => {
                  const text = event.currentTarget.value
                  edit(
                    name,
                    field.type === "string"
                      ? text
                      : text
                        ? Number(text)
                        : undefined
                  )
                }}
              />
            ) : (
              <Textarea
                id={inputId}
                className="min-h-24 resize-y bg-muted/25 font-mono text-xs leading-5"
                placeholder={
                  field.type === "array"
                    ? "[]"
                    : field.type === "object"
                      ? "{}"
                      : "JSON"
                }
                value={raw ?? JSON.stringify(value, null, 2) ?? ""}
                disabled={disabled}
                aria-invalid={invalidJson}
                spellCheck={false}
                onChange={(event) => {
                  const text = event.currentTarget.value
                  if (!text.trim()) return edit(name, undefined)
                  const parsed = jsonValue(text)
                  edit(name, parsed.valid ? parsed.value : value, text)
                }}
              />
            )}
          </Field>
        )
      })}
    </FieldGroup>
  )
}

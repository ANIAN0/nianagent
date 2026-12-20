import { useEffect, useRef, useState } from "react"
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react"
import type {
  TaskAction,
  TaskStep,
  RpcResults,
} from "@/contracts/rpc.generated"
import { feedbackFromError } from "@/lib/operation-issue"
import { rpcCall } from "@/lib/rpc/client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldLabel } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { ScheduleCatalogs } from "./schedule-editor"

type Schema = {
  description?: string
  picker?: "file" | "folder"
  fromOperation?: string
  type: string
  title?: string
  enum?: string[]
  fixed?: boolean
}
const fields = (schema: Record<string, unknown>) =>
  (schema.properties ?? {}) as Record<string, Schema>
const key = (ref: TaskAction["ref"]) =>
  [ref.provider.kind, ref.provider.id, ref.operation, ref.major].join("/")
type Option = { value: string; label: string }
function Options({
  value,
  options,
  change,
  label,
  disabled,
}: {
  value: string
  options: Option[]
  change: (value: string) => void
  label: string
  disabled: boolean
}) {
  return (
    <Select value={value || null} disabled={disabled} onValueChange={change}>
      <SelectTrigger aria-label={label} className="w-full min-w-0">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function Browse({
  folder,
  disabled,
  change,
}: {
  folder: boolean
  disabled: boolean
  change: (value: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState("")
  const picker = useRef<AbortController | null>(null)
  useEffect(() => () => picker.current?.abort(), [])
  async function choose() {
    if (picker.current) return
    const controller = new AbortController()
    picker.current = controller
    setBusy(true)
    setFailed("")
    try {
      const { path } = await rpcCall(
        "schedulePickPath",
        { folder },
        controller.signal
      )
      if (path && !controller.signal.aborted) change(path)
    } catch (error) {
      if (!controller.signal.aborted)
        setFailed(feedbackFromError(error).message)
    } finally {
      picker.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={disabled || busy}
        onClick={() => void choose()}
      >
        {folder ? "选择目录" : "选择文件"}
      </Button>
      {failed && (
        <p role="alert" className="text-destructive">
          {failed} 可直接输入路径。
        </p>
      )}
    </>
  )
}

function AppInput({
  value,
  change,
  disabled,
}: {
  value: string
  change: (v: string) => void
  disabled: boolean
}) {
  const [apps, setApps] = useState<RpcResults["scheduleApps"]["items"]>([])
  const [focus, setFocus] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!focus || value.length > 120) return
    const controller = new AbortController()
    const timer = setTimeout(
      () =>
        void rpcCall("scheduleApps", { query: value }, controller.signal).then(
          (r) => {
            if (!controller.signal.aborted) {
              setApps(r.items)
              setFailed(false)
            }
          },
          () => {
            if (!controller.signal.aborted) setFailed(true)
          }
        ),
      180
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [value, focus])
  return (
    <>
      <Input
        required
        disabled={disabled}
        aria-label="应用或绝对路径"
        placeholder="搜索应用或输入 EXE 路径"
        value={value}
        onFocus={() => setFocus(true)}
        onChange={(e) => {
          change(e.target.value)
          setFocus(true)
          setApps([])
        }}
      />
      {focus && failed && (
        <p className="text-destructive">应用列表不可用，可输入程序路径。</p>
      )}
      {focus && !!apps.length && (
        <div className="max-h-36 overflow-auto rounded-md border">
          {apps.map((app) => (
            <Button
              disabled={disabled}
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              key={app.name}
              onClick={() => {
                change(app.target)
                setFocus(false)
              }}
            >
              <span className="truncate">{app.name}</span>
            </Button>
          ))}
        </div>
      )}
    </>
  )
}

export function ActionSteps({
  steps,
  change,
  disabled,
  catalogs,
}: {
  steps: TaskStep[]
  change: (steps: TaskStep[]) => void
  disabled: boolean
  catalogs: ScheduleCatalogs
}) {
  const [actions, setActions] = useState<TaskAction[]>()
  const [failed, setFailed] = useState(false)
  const [revision, reload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void rpcCall("scheduleActions", {}, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setActions(value.items)
      },
      () => {
        if (!controller.signal.aborted) setFailed(true)
      }
    )
    return () => controller.abort()
  }, [revision])
  const find = (step: TaskStep) =>
    actions?.find((a) => key(a.ref) === key(step.action))
  function move(i: number, j: number) {
    const list = [...steps]
    list.splice(j, 0, ...list.splice(i, 1))
    change(list)
  }
  if (failed)
    return (
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setFailed(false)
          reload(revision + 1)
        }}
      >
        动作读取失败，重新读取
      </Button>
    )
  if (!actions) return <p role="status">正在读取动作…</p>
  return (
    <div className="grid min-w-0 gap-3">
      {steps.map((step, i) => {
        const action = find(step)
        const agent =
          step.action.provider.kind === "host" &&
          step.action.provider.id === "agent"
        const update = (
          name: string,
          value: unknown,
          source?: TaskStep["bindings"][number]["source"]
        ) => {
          const args = { ...step.args }
          const target = "/" + name
          const bindings = step.bindings.filter((b) => b.target !== target)
          if (value === undefined) delete args[name]
          else args[name] = value
          if (source) bindings.push({ target, source })
          if (agent && name === "connectionId") delete args.modelId
          change(steps.map((s) => (s === step ? { ...s, args, bindings } : s)))
        }
        return (
          <section
            key={step.id}
            className="grid min-w-0 gap-3 rounded-lg border p-3"
          >
            <div className="flex min-w-0 items-center gap-1">
              <h3 className="min-w-0 flex-1 truncate text-sm font-medium">
                {i + 1}. {action?.title ?? step.action.operation}
              </h3>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled || !i}
                aria-label="上移步骤"
                onClick={() => move(i, i - 1)}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled || i === steps.length - 1}
                aria-label="下移步骤"
                onClick={() => move(i, i + 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label="删除步骤"
                onClick={() => change(steps.filter((s) => s !== step))}
              >
                <Trash2 />
              </Button>
            </div>
            {!action ? (
              <p className="text-destructive">
                请启用 {step.action.provider.id} 或替换此步骤。
              </p>
            ) : (
              Object.entries(fields(action.input)).map(([name, schema]) => {
                const label = schema.title ?? name
                const required = (
                  action.input.required as string[] | undefined
                )?.includes(name)
                const binding = step.bindings.find(
                  (b) => b.target === "/" + name
                )
                const choices = steps.slice(0, i).flatMap((prior, index) =>
                  Object.entries(fields(find(prior)?.output ?? {}))
                    .filter(
                      ([, s]) =>
                        s.type === schema.type &&
                        (!schema.fromOperation ||
                          (prior.action.operation === schema.fromOperation &&
                            prior.action.provider.id ===
                              step.action.provider.id))
                    )
                    .map(([field, s]) => ({
                      label:
                        index +
                        1 +
                        ". " +
                        (find(prior)?.title ?? "") +
                        " · " +
                        (s.title ?? field),
                      value: prior.id + "/" + field,
                    }))
                )
                const canBind =
                  !schema.fixed &&
                  (agent
                    ? name === "prompt"
                    : (step.action.provider.kind === "host" &&
                        step.action.provider.id === "system") ||
                      (step.action.provider.kind === "plugin" &&
                        action.effect !== "execute"))
                const current = step.args[name]
                const value = String(current ?? "")
                const set = (v: string) =>
                  update(name, v === "" && !required ? undefined : v)
                let options = schema.enum?.map((v) => ({ value: v, label: v }))
                if (agent && name === "workspaceId")
                  options = catalogs.workspaces.items.map((w) => ({
                    label: w.name,
                    value: w.id,
                  }))
                if (agent && name === "connectionId")
                  options = catalogs.models.connections.map((c) => ({
                    label: c.name || c.id,
                    value: c.id,
                  }))
                if (agent && name === "modelId")
                  options =
                    catalogs.models.connections
                      .find((c) => c.id === step.args.connectionId)
                      ?.models.map((m) => ({
                        label: m.name || m.id,
                        value: m.id,
                      })) ?? []
                const bound = binding
                  ? binding.source.stepId + binding.source.path
                  : schema.fromOperation
                    ? ""
                    : "fixed"
                return (
                  <Field key={name}>
                    <FieldLabel>
                      {label}
                      {!required ? "（可选）" : ""}
                    </FieldLabel>
                    {canBind &&
                      (!!choices.length ||
                        binding ||
                        !!schema.fromOperation) && (
                        <Options
                          disabled={disabled}
                          label={
                            schema.fromOperation
                              ? "选择打开的受控页面"
                              : "参数来源"
                          }
                          value={bound}
                          options={[
                            ...(!schema.fromOperation
                              ? [{ value: "fixed", label: "固定值" }]
                              : []),
                            ...choices,
                          ]}
                          change={(v) => {
                            const [stepId, field] = v.split("/")
                            update(
                              name,
                              undefined,
                              v === "fixed"
                                ? undefined
                                : { kind: "step", stepId, path: "/" + field }
                            )
                          }}
                        />
                      )}
                    {schema.fromOperation && !binding ? (
                      <p className="text-xs text-muted-foreground">
                        请先添加「打开受控网页」，再引用其页面。
                      </p>
                    ) : binding ? (
                      !choices.some((o) => o.value === bound) && (
                        <p className="text-destructive">请重新选择前序输出。</p>
                      )
                    ) : options ? (
                      <Options
                        label={"选择" + label}
                        value={value}
                        change={set}
                        options={options}
                        disabled={disabled}
                      />
                    ) : step.action.operation === "openApp" &&
                      name === "target" ? (
                      <AppInput
                        value={value}
                        disabled={disabled}
                        change={set}
                      />
                    ) : schema.type === "array" ? (
                      <Textarea
                        aria-label={label}
                        placeholder="每行一个参数"
                        disabled={disabled}
                        value={Array.isArray(current) ? current.join("\n") : ""}
                        onChange={(e) =>
                          update(
                            name,
                            e.target.value
                              ? e.target.value.split("\n")
                              : undefined
                          )
                        }
                      />
                    ) : schema.type === "boolean" ? (
                      <Options
                        label={label}
                        value={value}
                        change={(v) => update(name, v === "true")}
                        options={[
                          { value: "true", label: "是" },
                          { value: "false", label: "否" },
                        ]}
                        disabled={disabled}
                      />
                    ) : ["prompt", "text", "content"].includes(name) ? (
                      <Textarea
                        aria-label={label}
                        required={required}
                        disabled={disabled}
                        value={value}
                        onChange={(e) => set(e.target.value)}
                      />
                    ) : (
                      <Input
                        aria-label={label}
                        required={required}
                        disabled={disabled}
                        value={value}
                        type={schema.type === "integer" ? "number" : "text"}
                        onChange={(e) =>
                          schema.type === "integer"
                            ? update(
                                name,
                                e.target.value
                                  ? Number(e.target.value)
                                  : undefined
                              )
                            : set(e.target.value)
                        }
                      />
                    )}
                    {schema.description && (
                      <p className="text-xs wrap-anywhere text-muted-foreground">
                        {schema.description}
                      </p>
                    )}
                    {!binding && schema.picker && (
                      <Browse
                        folder={schema.picker === "folder"}
                        disabled={disabled}
                        change={set}
                      />
                    )}
                  </Field>
                )
              })
            )}
          </section>
        )
      })}
      <Options
        label={steps.length ? "添加下一步" : "选择动作"}
        disabled={disabled || steps.length >= 32}
        value=""
        options={actions.map((a) => ({
          value: key(a.ref),
          label:
            a.title +
            (a.ref.provider.kind === "plugin" ? " · " + a.ref.provider.id : ""),
        }))}
        change={(id) => {
          const selected = actions.find((a) => key(a.ref) === id)!
          const ref = selected.ref
          const bindings: TaskStep["bindings"] = []
          for (const [name, schema] of Object.entries(fields(selected.input))) {
            if (!schema.fromOperation) continue
            const source = steps.findLast(
              (prior) =>
                prior.action.operation === schema.fromOperation &&
                prior.action.provider.id === ref.provider.id &&
                fields(find(prior)?.output ?? {})[name]?.type === schema.type
            )
            if (source)
              bindings.push({
                target: "/" + name,
                source: { kind: "step", stepId: source.id, path: "/" + name },
              })
          }
          const defaults =
            ref.provider.kind === "host" && ref.provider.id === "agent"
              ? { permissionMode: "read-only", thinking: "off" }
              : {}
          change([
            ...steps,
            {
              id: crypto.randomUUID(),
              args: defaults,
              action: ref,
              bindings,
            },
          ])
        }}
      />
    </div>
  )
}

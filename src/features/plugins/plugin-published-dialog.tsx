import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { rpcCall } from "@/lib/rpc/client"
import type { RpcResults } from "@/contracts/rpc.generated"

export function PublishedPluginDialog({
  onClose,
  onApplied,
}: {
  onClose(): void
  onApplied(): void
}) {
  const [sources, setSources] = useState<string[]>([])
  const [source, setSource] = useState(
    "https://github.com/ANIAN0/nianagent-plugins"
  )
  const [catalog, setCatalog] = useState<RpcResults["pluginPublishedCatalog"]>()
  const [selection, setSelection] = useState<string[]>([])
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const origins = await rpcCall(
          "pluginPublishedSources",
          { action: "list" },
          controller.signal
        )
        setSources(origins)
        if (origins.length)
          setCatalog(
            await rpcCall("pluginPublishedCatalog", {}, controller.signal)
          )
      } catch (error) {
        if (!controller.signal.aborted) setMessage(String(error))
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [])
  const items = catalog?.items ?? []
  const selected = new Set(selection)
  for (const item of items)
    if (selected.has(item.id))
      for (const dep of item.dependencies)
        if (items.some((candidate) => candidate.id === dep && candidate.update))
          selected.add(dep)
  const impacted = items.filter(
    (item) =>
      item.installed.trim() && item.dependencies.some((id) => selected.has(id))
  )
  async function act(action: "refresh" | "add" | "remove" | "install") {
    setBusy(true)
    setMessage("")
    try {
      if (action === "add" || action === "remove") {
        setSources(await rpcCall("pluginPublishedSources", { action, source }))
        setCatalog(undefined)
      }
      if (action === "install" && catalog) {
        const result = await rpcCall("pluginPublishedApply", {
          tag: catalog.tag,
          selection: items
            .filter((item) => selected.has(item.id))
            .map(({ id, state }) => ({ id, state })),
        })
        setMessage(
          result.map((item) => item.id + " · " + item.message).join("\n")
        )
        onApplied()
      }
      setSelection([])
      if (action !== "remove")
        setCatalog(await rpcCall("pluginPublishedCatalog", {}))
    } catch (error) {
      setMessage((previous) =>
        [previous, String(error)].filter(Boolean).join("\n")
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>发布仓库</DialogTitle>
          <DialogDescription>选择要安装或升级的插件。</DialogDescription>
        </DialogHeader>
        {sources.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-all">{sources[0]}</span>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void act("refresh")}
            >
              刷新目录
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void act("remove")}
            >
              移除来源
            </Button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Input
              aria-label="GitHub 仓库地址"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
            <Button disabled={busy} onClick={() => void act("add")}>
              关联仓库
            </Button>
          </div>
        )}
        {catalog && (
          <fieldset className="grid gap-2">
            <legend>{catalog.tag}</legend>
            {items.map((item) => (
              <label key={item.id} className="flex min-w-0 items-start gap-2">
                <input
                  type="checkbox"
                  checked={selected.has(item.id)}
                  disabled={
                    busy ||
                    !item.update ||
                    (selected.has(item.id) && !selection.includes(item.id))
                  }
                  onChange={(event) =>
                    setSelection(
                      event.target.checked
                        ? [...selection, item.id]
                        : selection.filter((id) => id !== item.id)
                    )
                  }
                />
                <span className="min-w-0 break-all">
                  {item.id}
                  <small className="block text-muted-foreground">
                    已装 {item.installed || "无"} · 运行 {item.running || "无"}{" "}
                    · 候选 {item.candidate}
                  </small>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {impacted.length > 0 && (
          <p className="text-sm">
            共享服务变更影响 {impacted.map((i) => i.id).join("、")}
          </p>
        )}
        {message && (
          <p role="status" className="text-sm break-words whitespace-pre-line">
            {message}
          </p>
        )}
        {busy ? (
          <p role="status">处理中…</p>
        ) : (
          catalog && (
            <Button
              disabled={!selected.size}
              onClick={() => void act("install")}
            >
              应用所选更新（{selected.size}）
            </Button>
          )
        )}
      </DialogContent>
    </Dialog>
  )
}

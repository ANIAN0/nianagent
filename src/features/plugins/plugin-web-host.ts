import { invoke, isTauri } from "@tauri-apps/api/core"
import { profileLocalStorage } from "@/lib/rpc/profile-storage"
import { rpcCall } from "@/lib/rpc/client"
import type { InstalledEditor } from "@/contracts/desktop.generated"
import type { PluginWebSDK } from "./plugin-api"

export function pluginWebHostExtras(
  id: string,
  declared: readonly string[],
  scopedSignal: (signal?: AbortSignal) => AbortSignal
): Pick<PluginWebSDK["host"], "storage" | "files" | "runtimeSnapshot"> {
  const storageKey = (key: string) => {
    if (key.length === 0 || key.length > 256)
      throw new Error("插件存储键无效。")
    return `moon.plugin.${id}:${key}`
  }
  // Move historical unscoped keys once. All subsequent reads use the same namespace.
  const legacy = [
    { plugin: "agents-md", name: "agents-md:last-publication" },
    { plugin: "project-manager", prefix: "moon.project-manager.receipt." },
  ]
  scopedSignal().throwIfAborted()
  const keys = Array.from({ length: profileLocalStorage.length }, (_, index) =>
    profileLocalStorage.key(index)
  )
  for (const key of keys) {
    if (
      !key ||
      !legacy.some(
        ({ plugin, name, prefix }) =>
          id === plugin && (key === name || (prefix && key.startsWith(prefix)))
      )
    )
      continue
    const value = profileLocalStorage.getItem(key)
    const next = storageKey(key)
    if (value !== null && profileLocalStorage.getItem(next) === null)
      profileLocalStorage.setItem(next, value)
    profileLocalStorage.removeItem(key)
  }
  return {
    storage: {
      getItem: (key) => profileLocalStorage.getItem(storageKey(key)),
      setItem(key, value) {
        scopedSignal().throwIfAborted()
        profileLocalStorage.setItem(storageKey(key), value)
      },
    },
    ...(declared.includes("web.runtimeSnapshot") && {
      runtimeSnapshot: (signal?: AbortSignal) =>
        rpcCall("pluginRuntimeSnapshot", {}, scopedSignal(signal)),
    }),
    ...(declared.includes("web.files") && {
      files: {
        async copyPath(path) {
          scopedSignal().throwIfAborted()
          if (isTauri() && /Windows/i.test(navigator.userAgent))
            return invoke<void>("pet_clipboard_copy", { text: path })
          if (!navigator.clipboard?.writeText) throw new Error("剪贴板不可用。")
          await navigator.clipboard.writeText(path)
        },
        async tools(sessionId, signal) {
          const current = await rpcCall(
            "conversationRead",
            { sessionId },
            scopedSignal(signal)
          )
          return current.messages
            .flatMap((message) => message.tools || [])
            .filter((tool) => tool.status === "success" && !!tool.artifact)
        },
        ...(isTauri() && {
          desktop: {
            editors: () => invoke<InstalledEditor[]>("file_editors"),
            chooseEditor: () => invoke<string | null>("file_choose_editor"),
            exportFile: (path: string, name: string) =>
              invoke<string | null>("file_export", { input: { path, name } }),
            open: (path: string, program: string | null) =>
              invoke<void>("file_open", { input: { path, program } }),
          },
        }),
      },
    }),
  }
}

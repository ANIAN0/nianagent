import { invoke, isTauri } from "@tauri-apps/api/core"
import { profileLocalStorage } from "@/lib/rpc/profile-storage"
import { rpcCall } from "@/lib/rpc/client"
import type { InstalledEditor } from "@/contracts/desktop.generated"
import type { PluginWebSDK } from "./plugin-api"

export function pluginWebHostExtras(
  id: string,
  scopedSignal: (signal?: AbortSignal) => AbortSignal
): Pick<PluginWebSDK["host"], "storage" | "files" | "runtimeSnapshot"> {
  const storageKey = (key: string) => {
    if (
      (id === "agents-md" && key === "agents-md:last-publication") ||
      (id === "project-manager" &&
        key.startsWith("moon.project-manager.receipt."))
    )
      return key
    if (key.length === 0 || key.length > 256)
      throw new Error("插件存储键无效。")
    return `moon.plugin.${id}:${key}`
  }
  return {
    storage: {
      getItem: (key) => profileLocalStorage.getItem(storageKey(key)),
      setItem(key, value) {
        scopedSignal().throwIfAborted()
        profileLocalStorage.setItem(storageKey(key), value)
      },
    },
    ...(id === "logs" && {
      runtimeSnapshot: (signal?: AbortSignal) =>
        rpcCall("pluginRuntimeSnapshot", {}, scopedSignal(signal)),
    }),
    ...(id === "file-workbench" && {
      files: {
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

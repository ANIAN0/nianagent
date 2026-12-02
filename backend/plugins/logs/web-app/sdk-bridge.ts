import { createElement, type ComponentProps, type ElementType } from "react"
import type { PluginWebSDK } from "../../../../packages/plugin-sdk/web"

let current: PluginWebSDK | undefined
export const bindSdk = (sdk: PluginWebSDK) => {
  current = sdk
}
export function getSdk() {
  if (!current) throw new Error("插件界面尚未绑定 Moon SDK。")
  return current
}
const component =
  (name: keyof PluginWebSDK["ui"]) => (props: ComponentProps<ElementType>) =>
    createElement(getSdk().ui[name], props)
export const Alert = component("Alert")
export const AlertDescription = component("AlertDescription")
export const AlertTitle = component("AlertTitle")
export const Badge = component("Badge")
export const Button = component("Button")
export const ButtonPrimitive = component("ButtonPrimitive")
export const Dialog = component("Dialog")
export const DialogContent = component("DialogContent")
export const DialogDescription = component("DialogDescription")
export const DialogHeader = component("DialogHeader")
export const DialogTitle = component("DialogTitle")
export const Empty = component("Empty")
export const EmptyDescription = component("EmptyDescription")
export const EmptyHeader = component("EmptyHeader")
export const EmptyTitle = component("EmptyTitle")
export const Input = component("Input")
export const Select = component("Select")
export const SelectContent = component("SelectContent")
export const SelectGroup = component("SelectGroup")
export const SelectItem = component("SelectItem")
export const SelectTrigger = component("SelectTrigger")
export const SelectValue = component("SelectValue")
export const Skeleton = component("Skeleton")
export const Tabs = component("Tabs")
export const TabsContent = component("TabsContent")
export const TabsList = component("TabsList")
export const TabsTrigger = component("TabsTrigger")
export const callPlugin = <T>(
  _plugin: string,
  operation: string,
  input: object,
  sessionId?: string,
  signal?: AbortSignal
) => getSdk().call<T>(operation, input, sessionId, signal)
export const notifyToast: PluginWebSDK["host"]["notify"] = (...args) =>
  getSdk().host.notify(...args)

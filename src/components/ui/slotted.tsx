import * as React from "react"
import { renderElement } from "@ui-sdk/react/primitive"

export function Slotted({
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>) {
  const child = React.Children.only(children)
  if (!React.isValidElement(child))
    throw new Error("Slotted requires one element")
  return renderElement("span", props, child)
}

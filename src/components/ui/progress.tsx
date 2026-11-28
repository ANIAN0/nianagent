import * as React from "react"
import { cn } from "cn"
import {
  Progress as ProgressPrimitive,
  ProgressIndicator as ProgressIndicatorPrimitive,
} from "@ui-sdk/react/progress"

function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive>) {
  return (
    <ProgressPrimitive
      data-slot="progress"
      value={value}
      className={cn(
        "relative flex h-1 w-full items-center overflow-x-hidden rounded-full bg-muted",
        className
      )}
      {...props}
    >
      <ProgressIndicatorPrimitive
        data-slot="progress-indicator"
        className="h-full bg-primary transition-[width] motion-reduce:transition-none"
      />
    </ProgressPrimitive>
  )
}

export { Progress }

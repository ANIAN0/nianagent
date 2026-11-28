import * as React from "react"
import { Check } from "lucide-react"
import { cn } from "cn"
import {
  RadioGroup as RadioGroupPrimitive,
  Radio as RadioPrimitive,
  RadioIndicator as RadioIndicatorPrimitive,
} from "@ui-sdk/react/radio"

function RadioGroup({
  className,
  onValueChange,
  ...props
}: Omit<React.ComponentProps<typeof RadioGroupPrimitive>, "onValueChange"> & {
  onValueChange?: (
    value: string,
    details: Parameters<
      NonNullable<
        React.ComponentProps<typeof RadioGroupPrimitive>["onValueChange"]
      >
    >[1]
  ) => void
}) {
  return (
    <RadioGroupPrimitive
      onValueChange={(next, details) => {
        if (next !== null) onValueChange?.(next, details)
      }}
      data-slot="radio-group"
      className={cn("grid w-full gap-2", className)}
      {...props}
    />
  )
}

function RadioGroupItem({
  className,
  variant = "circle",
  ...props
}: React.ComponentProps<typeof RadioPrimitive> & {
  variant?: "circle" | "check"
}) {
  return (
    <RadioPrimitive
      data-slot="radio-group-item"
      className={cn(
        "group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-input outline-none group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary",
        variant === "check" &&
          "rounded-none border-0 bg-transparent text-foreground dark:bg-transparent data-checked:bg-transparent data-checked:text-foreground dark:data-checked:bg-transparent",
        className
      )}
      {...props}
    >
      <RadioIndicatorPrimitive
        data-slot="radio-group-indicator"
        className="flex size-4 items-center justify-center"
      >
        {variant === "check" ? (
          <Check className="size-4" />
        ) : (
          <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary-foreground" />
        )}
      </RadioIndicatorPrimitive>
    </RadioPrimitive>
  )
}

export { RadioGroup, RadioGroupItem }

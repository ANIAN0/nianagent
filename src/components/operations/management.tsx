import { createManagementUi } from "@moon/plugin-sdk/management"
import { OperationFeedback } from "@/components/feedback/operation-feedback"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { SettingsConfirmDialog } from "./settings-confirmation"

export const {
  ActionGroup,
  ConfigurationForm,
  ServiceControls,
  SettingRow,
  SoftwareControls,
} = createManagementUi({
  Button,
  Field,
  FieldLabel,
  Spinner,
  OperationFeedback,
  SettingsConfirmDialog,
})

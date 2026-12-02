import type {
  ModelConnection,
  ModelDefinition,
} from "@/contracts/rpc.generated"

export function modelSelectionId(
  connection: ModelConnection,
  model: ModelDefinition
) {
  const legacy: Record<string, string> = {
    "openai/gpt-5.6-terra": "GPT-5.6 Terra",
    "deepseek/deepseek-chat": "DeepSeek V3.2",
    "anthropic/claude-sonnet-4-5": "Claude Sonnet 4.5",
  }
  return (
    legacy[`${connection.id}/${model.id}`] ?? `${connection.id}/${model.id}`
  )
}

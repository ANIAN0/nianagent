import { SessionWorkbench } from "@/sessions/SessionWorkbench"

export default async function SessionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  return <SessionWorkbench initialSessionId={decodeURIComponent(id)} />
}

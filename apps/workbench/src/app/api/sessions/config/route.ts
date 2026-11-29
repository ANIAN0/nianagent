import { NextResponse } from "next/server"
import { getSessionsRuntime } from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function GET() {
  const runtime = await getSessionsRuntime()
  try {
    runtime.gate.assertModuleEnabled()
    const snapshot = runtime.gate.getSnapshot()
    const syncMeta = runtime.store.getSyncMeta()
    return NextResponse.json({
      moduleEnabled: snapshot.moduleEnabled,
      policyVersion: snapshot.policyVersion,
      config: snapshot.config,
      syncMeta,
    })
  } catch (error) {
    return runtime.toErrorResponse(error)
  }
}

export async function POST(request: Request) {
  const runtime = await getSessionsRuntime()
  try {
    runtime.gate.assertModuleEnabled()
    const body = (await request.json()) as Record<string, unknown>
    const updated = await runtime.gate.updateConfig(body)
    const snapshot = runtime.gate.getSnapshot()
    const purged = runtime.store.purgeByPolicy(snapshot)
    void runtime.indexer.triggerFullScan().catch(() => {})
    return NextResponse.json({
      config: updated,
      policyVersion: snapshot.policyVersion,
      purged,
    })
  } catch (error) {
    return runtime.toErrorResponse(error)
  }
}

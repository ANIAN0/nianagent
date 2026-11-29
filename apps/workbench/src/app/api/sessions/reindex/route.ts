import { NextResponse } from "next/server"
import { getSessionsRuntime } from "@/server/sessions-runtime"

export const dynamic = "force-dynamic"

export async function POST() {
  const runtime = await getSessionsRuntime()
  try {
    runtime.gate.assertModuleEnabled()
    void runtime.indexer.triggerFullScan({ force: true }).catch(() => {})
    return NextResponse.json({ ok: true, status: "scanning" })
  } catch (error) {
    return runtime.toErrorResponse(error)
  }
}

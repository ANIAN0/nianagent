import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { createWorkbenchSupervisor } from "../../backend/loopback-host.mjs"
import { sessionWorkbenchOperations } from "../../backend/plugins/session-workbench/contract.mjs"
import {
  workbenchDirectories,
  workbenchSettingsFile,
} from "../../backend/workbench-settings.mjs"

test("an occupied port can recover into a slow, verified workbench", async (t) => {
  const plugins = await mkdtemp(join(tmpdir(), "moon-workbench-status-"))
  let matches = false
  const server = createServer(async (_request, response) => {
    if (matches) await delay(1800)
    response.end(
      JSON.stringify({
        ok: true,
        app: "moon-workbench",
        pid: process.pid,
        port: server.address().port,
        dataDirs: workbenchDirectories(
          matches ? plugins : join(plugins, "other")
        ),
      })
    )
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const supervisor = createWorkbenchSupervisor(plugins)
  t.after(async () => {
    await supervisor.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(plugins, { recursive: true, force: true })
  })
  await writeFile(
    workbenchSettingsFile(plugins),
    JSON.stringify({
      revision: 0,
      port: server.address().port,
    })
  )
  const module = supervisor.forModule("sessions", sessionWorkbenchOperations)
  const read = async () =>
    (await module.baseOperations.status.execute({})).value
  assert.equal((await read()).running, false)
  matches = true
  assert.equal((await read()).running, true)
  assert.equal((await read()).issue, "")
  matches = false
  assert.equal((await read()).running, false)
})

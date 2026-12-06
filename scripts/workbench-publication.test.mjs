import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { PluginBuildStore, readPluginBuild } from "../backend/plugin-builds.mjs"
import { PublishedPlugins } from "../backend/plugin-published.mjs"
import {
  createSwitchOwner,
  setWorkerSwitch,
} from "../backend/desktop-switches.mjs"
import { createRemoteAccessService } from "../backend/remote-access/host.mjs"
import { createMcpGatewayService } from "../backend/mcp-gateway.mjs"

test("维护期间两个外部入口拒绝懒启动，恢复后远程访问保留停用设置", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "moon-maintenance-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const remote = createRemoteAccessService(root, {})
  const gateway = createMcpGatewayService(root, {})
  try {
    await remote.quiesce()
    await gateway.quiesce()
    await assert.rejects(remote.initialize(), /维护/)
    await assert.rejects(gateway.initialize(), /维护/)
    await remote.resume()
    assert.equal((await remote.status()).enabled, false)
  } finally {
    await remote.close()
    await gateway.close()
  }
})

test("旧 worker 延迟释放不能撤销同一插件新 worker 的开关", async () => {
  const calls = []
  const apply = async (enabled) => calls.push(enabled)
  const old = createSwitchOwner("capture", 1)
  const current = createSwitchOwner("capture", 2)
  await Promise.all([
    setWorkerSwitch("capture", old, true, apply),
    setWorkerSwitch("capture", current, true, apply),
    setWorkerSwitch("capture", old, false, apply),
  ])
  await setWorkerSwitch("capture", current, false, apply)
  await assert.rejects(setWorkerSwitch("capture", old, true, apply), /替换/)
  assert.deepEqual(calls, [true, true, false])
})

test("新模块后台激活失败保留旧组合，成功后一同恢复页面和后台指针", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "moon-publication-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const builds = new PluginBuildStore(root)
  const id = "bookmarks"
  async function make(buildId, frontend) {
    const dir = builds.release(id, buildId)
    await mkdir(dir, { recursive: true })
    const entry = frontend ? "index.mjs" : "app.mjs"
    await writeFile(join(dir, entry), "export {}")
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: id,
        version: "1.0.0",
        moon: {
          id,
          apiVersion: 1,
          hostRange: "^1",
          buildId,
          ...(frontend
            ? { web: entry, frontendOnly: true }
            : {
                app: entry,
                appRuntime: "on-demand-process",
                operations: {},
                workbenchModule: id,
              }),
        },
      })
    )
    return readPluginBuild(dir)
  }
  const old = await make("old", false)
  const backend = await make("new", false)
  const plugin = await make("page", true)
  await builds.select(id, old.buildId)
  await mkdir(join(root, "moon-workbench"), { recursive: true })
  await builds.select("moon-workbench", "previous")
  const entry = { id, state: "active", enabled: true, backendBuild: old }
  let fail = true
  const host = {
    builds,
    entries: new Map([[id, entry]]),
    entryForIdentity: () => entry,
    baseBuild: (item) => item.backendBuild,
    buildWaitReason() {},
    checkBuildExpectation() {},
    stop: async (item) => {
      item.state = "disabled"
    },
    start: async (item) => {
      item.state = fail && item.backendBuild === backend ? "failed" : "active"
    },
    useBackendBuild: (item, build) => {
      item.backendBuild = build
    },
    useWebBuild: (item, build) => {
      item.webBuild = build
    },
    notifyBuildChange() {},
    async applyPublication(service, signal, expectation, web, group) {
      await group.stopPrevious()
      await group.activate()
      await builds.select("moon-workbench", service.buildId)
    },
  }
  const published = new PublishedPlugins(host)
  const apply = () =>
    published.applyGroup(
      { buildId: "target" },
      [{ id }],
      new Map([
        [id, { backend, plugin, expectation: {} }],
        ["moon-workbench", { expectation: {} }],
      ])
    )
  await assert.rejects(apply(), /候选|激活/)
  assert.equal(entry.backendBuild, old)
  assert.equal(entry.state, "active")
  assert.equal((await builds.selection("moon-workbench")).buildId, "previous")
  assert.equal((await builds.selection(id)).buildId, "old")
  fail = false
  await apply()
  const pointer = await builds.selection(id)
  assert.equal(pointer.buildId, "new")
  assert.equal(pointer.frontendBuildId, "page")
  assert.equal(entry.webBuild.buildId, "page")
  assert.equal(published.blocked.size, 0)
  // Simulate a restart after the service commit and before the member pointer write.
  await writeFile(
    published.groupJournal,
    JSON.stringify({
      target: "target",
      pages: [{ id, next: pointer }],
    })
  )
  await builds.select(id, old.buildId)
  const restarted = new PublishedPlugins(host)
  await restarted.recoverGroup()
  assert.deepEqual(await builds.selection(id), pointer)
  await restarted.recoverGroup()
})

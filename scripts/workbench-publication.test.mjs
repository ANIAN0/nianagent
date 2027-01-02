import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { PluginHost } from "../backend/plugin-host.mjs"
import {
  connectHotkeyHost,
  acceptHotkeyMessage,
  closeHotkeyHost,
} from "../backend/native-hotkeys.mjs"
import {
  connectTranslationHost,
  acceptTranslationReply,
  closeTranslationHost,
} from "../backend/native-translation.mjs"
import { PluginBuildStore, readPluginBuild } from "../backend/plugin-builds.mjs"
import { PublishedPlugins } from "../backend/plugin-published.mjs"
import {
  createSwitchOwner,
  enablePluginSwitch,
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
          schemaVersion: 2,
          name: id,
          version: "1.0.0",
          ui: { summary: "Bookmark fixture" },
          dependencies: ["moon-workbench"],
          compatibility: {
            webSdk: "^2.0.0",
            ...(frontend && { backend: "^1.0.0" }),
          },
          contributions: {
            pages: [
              { id: "workbench", title: id, host: "workbench", path: "/" + id },
            ],
          },
          hostRange: "^1",
          buildId,
          ...(frontend
            ? { web: entry, frontendOnly: true }
            : {
                app: entry,
                appRuntime: "on-demand-process",
                operations: {},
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

for (const restore of [false, true]) {
  test(
    restore
      ? "重启恢复可见贴图时唤醒执行器"
      : "无贴图冷启动不创建 worker，首次热键原样投递",
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "moon-desktop-start-"))
      t.after(() => rm(root, { recursive: true, force: true }))
      const pid = process.env.MOON_DESKTOP_PID
      process.env.MOON_DESKTOP_PID = String(process.pid)
      const switches = []
      connectHotkeyHost((packet) => {
        switches.push([packet.owner.split(":")[0], packet.enabled])
        acceptHotkeyMessage({
          operation: "$desktopHotkeysReply",
          id: packet.id,
        })
      })
      connectTranslationHost((packet) => {
        switches.push(["translation", packet.enabled])
        acceptTranslationReply({
          operation: "$selectionTranslateReply",
          id: packet.id,
        })
      })
      t.after(() => {
        closeHotkeyHost()
        closeTranslationHost()
        if (pid === undefined) delete process.env.MOON_DESKTOP_PID
        else process.env.MOON_DESKTOP_PID = pid
      })
      const host = new PluginHost(root, {
        switchControl: {
          createSwitchOwner,
          enablePluginSwitch,
          setWorkerSwitch,
        },
      })
      const delivered = []
      host.ports.notify = (packet) => {
        if (packet.event?.event === "received")
          delivered.push(packet.event.payload)
      }
      await writeFile(
        join(root, "fixture.mjs"),
        `
      export async function activate(host) {
        host.onHotkey?.(action => host.emit("received", action))
        return { async close() {} }
      }
    `
      )
      const entries = []
      try {
        for (const [id, cap] of [
          ["selection-translate", "translation"],
          ["screen-pin", "screenPin"],
        ]) {
          const manifest = {
            entries: { app: "fixture.mjs" },
            name: id,
            capabilities: {
              backend:
                cap === "translation"
                  ? ["desktop.hotkey", "desktop.selection"]
                  : ["desktop.hotkey"],
            },
            contributions:
              cap === "translation"
                ? {
                    hotkeys: [
                      {
                        id: "translate.selection",
                        title: "选区",
                        input: "selection",
                      },
                    ],
                  }
                : {
                    hotkeys: [
                      {
                        id: "capture.region",
                        title: "截图",
                        operation: "region",
                      },
                    ],
                    restore: {
                      marker: "desktop-restore.json",
                      operation: "restore",
                    },
                  },
            desktopActivation: "host",
            appRuntime: "on-demand-process",
            operations: {},
            appIdleMs: 100,
          }
          const entry = {
            id,
            manifest,
            enabled: true,
            configuration: "{}",
            state: "disabled",
            generation: 0,
            source: root,
            backendBuild: { id, root, manifest },
          }
          entries.push(entry)
          if (restore && cap === "screenPin") {
            const dir = host.dataDirectory(entry)
            await mkdir(dir, { recursive: true })
            await writeFile(
              join(dir, "desktop-restore.json"),
              JSON.stringify({ schemaVersion: 1, hasVisiblePins: true })
            )
          }
          await host.start(entry)
          assert.equal(entry.state, "active", entry.error)
          if (!restore || cap === "translation")
            assert.equal(entry.application.status(), "按需启动")
        }
        assert.deepEqual(switches, [
          ["translation", true],
          ["selection-translate", true],
          ["screen-pin", true],
        ])
        if (!restore)
          acceptHotkeyMessage({
            operation: "$desktopHotkey",
            owner: "screen-pin:" + entries[1].generation,
            id: "capture.region",
          })
        for (let i = 0; !delivered.length && i < 200; i++) await delay(10)
        assert.deepEqual(delivered, [restore ? "restore" : "region"])
        for (
          let i = 0;
          entries[1].application.status() !== "按需启动" && i < 200;
          i++
        )
          await delay(10)
        assert.equal(entries[1].application.status(), "按需启动")
      } finally {
        for (const entry of entries.reverse())
          await entry.runtime?.close(() => entry.application?.close())
      }
      assert.deepEqual(switches.slice(3).sort(), [
        ["screen-pin", false],
        ["selection-translate", false],
        ["translation", false],
      ])
    }
  )
}

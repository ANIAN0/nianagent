import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { downloadAsset } from "./plugin-artifacts.mjs"
import { PublishedPlugins } from "./plugin-published.mjs"

for (const resume of [true, false]) {
  test(
    resume
      ? "下载中断后从正确字节续传并校验"
      : "服务器忽略 Range 时从头重写并校验",
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "moon-resume-"))
      t.after(() => rm(root, { recursive: true, force: true }))
      const body = Buffer.from("verified plugin archive")
      const digest = createHash("sha256").update(body).digest("hex")
      const asset = { size: body.length, digest: "sha256:" + digest }
      const download = async (id, fetchResource, report) => {
        const staging = join(root, id)
        await mkdir(staging)
        await downloadAsset(
          "https://example.test/archive",
          staging,
          "archive",
          false,
          undefined,
          asset,
          report,
          fetchResource
        )
      }
      await assert.rejects(
        download("first", () => new Response(body.subarray(0, 5)))
      )
      assert.equal((await stat(join(root, digest + ".part"))).size, 5)
      await assert.rejects(
        download(
          "wrong-range",
          () =>
            new Response(body.subarray(5), {
              status: 206,
              headers: {
                "content-range": `bytes 0-${body.length - 1}/${body.length}`,
              },
            })
        ),
        /HTTP 206/
      )
      await assert.rejects(stat(join(root, digest + ".part")), {
        code: "ENOENT",
      })
      await assert.rejects(
        download("retry", () => new Response(body.subarray(0, 5)))
      )
      const progress = []
      await download(
        "second",
        (_, { headers }) => {
          assert.equal(headers.Range, "bytes=5-")
          return resume
            ? new Response(body.subarray(5), {
                status: 206,
                headers: {
                  "content-range": `bytes 5-${body.length - 1}/${body.length}`,
                },
              })
            : new Response(body)
        },
        (...event) => progress.push(event)
      )
      assert.deepEqual(progress[0], ["下载", resume ? 5 : 0, body.length])
      assert.deepEqual(await readFile(join(root, "second", "archive")), body)
      await assert.rejects(stat(join(root, digest + ".part")), {
        code: "ENOENT",
      })
      await assert.rejects(
        download("corrupt", () => new Response(Buffer.alloc(body.length))),
        /SHA-256/
      )
      await assert.rejects(stat(join(root, digest + ".part")), {
        code: "ENOENT",
      })
    }
  )
}

test("后台安装可重连、阻止重复启动、可取消并重新开始", async () => {
  const published = new PublishedPlugins({ assertLocalManagement() {} })
  published.apply = (_tag, _selection, signal, report) =>
    new Promise((_resolve, reject) => {
      report("workbench", "下载", 5, 10)
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      })
    })
  const task = published.start("catalog", [{ id: "workbench" }])
  assert.equal(task.phase, "running")
  assert.equal(published.install.received, 5)
  assert.throws(() => published.start("catalog", [{ id: "workbench" }]), /已有/)
  published.cancel("stale-task")
  assert.equal(published.installController.signal.aborted, false)
  published.cancel(task.taskId)
  await published.installFinished
  assert.equal(task.phase, "cancelled")
  published.apply = async () => [
    { id: "workbench", ok: false, message: "磁盘已满" },
  ]
  const retry = published.start("catalog", [{ id: "workbench" }])
  await published.installFinished
  assert.equal(retry.phase, "failed")
  assert.equal(retry.results[0].message, "磁盘已满")
})

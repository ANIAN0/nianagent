import assert from "node:assert/strict"
import test from "node:test"
import { createProcessApplication } from "./plugin-app-process.mjs"
import { createPluginRuntime } from "./plugin-capabilities.mjs"

const child = `
  const input = require("node:readline").createInterface({ input: process.stdin });
  console.log(JSON.stringify({ type: "hello" }));
  input.on("line", (line) => {
    const packet = JSON.parse(line);
    if (packet.type === "crash") process.exit(9);
    console.log(JSON.stringify({ type: "response", data: packet.data }));
  });
`
const fixture = `
  import { createInterface } from "node:readline";
  export async function activate(host) {
    const proc = await host.processes.supervise({
      binary: process.execPath, args: ["-e", ${JSON.stringify(child)}],
      name: "integration-test", stdinMode: "pipe", onQuiesce: "stop", graceMs: 350,
    });
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const hello = JSON.parse((await lines.next()).value);
    host.emit("started", proc.pid);
    async function write(packet) { await proc.write(JSON.stringify(packet) + "\\n"); }
    async function rejectedWrite(text) {
      try { await proc.write(text); return ""; }
      catch (error) { return error.message; }
    }
    return {
      operations: {
        exchange: { async execute({ text }) {
          await write({ type: "request", data: text });
          return { hello, reply: JSON.parse((await lines.next()).value) };
        } },
        invalid: { async execute() {
          return { oversized: await rejectedWrite("月".repeat(88000)) };
        } },
        crash: { async execute() {
          await write({ type: "crash" });
          return { exit: await proc.done, error: await rejectedWrite("{}\\n") };
        } },
      },
      async close() { await proc.stop(); host.emit("closed", proc.pid); },
    };
  }
`

async function setup(t) {
  const operations = { exchange: {}, invalid: {}, crash: {} }
  const build = {
    id: "stdio-test",
    root: process.cwd(),
    manifest: { operations },
  }
  const events = new Map()
  const runtime = createPluginRuntime(
    build,
    {
      directory: process.cwd(),
      generation: 1,
      configuration: {},
      emit: (name, data) => events.set(name, data),
    },
    {}
  )
  const app = createProcessApplication(build, runtime, {
    url: `data:text/javascript;base64,${Buffer.from(fixture).toString("base64")}`,
    timeout: 5000,
  })
  t.after(() => runtime.close(() => app.close()))
  return { app, runtime, events }
}

test(
  "worker receives the startup hello and exchanges UTF-8 NDJSON with a supervised child",
  { timeout: 12000 },
  async (t) => {
    const { app } = await setup(t)
    assert.deepEqual(
      await app.operations.exchange.execute({ text: "月亮 🌙" }),
      {
        hello: { type: "hello" },
        reply: { type: "response", data: "月亮 🌙" },
      }
    )
    assert.match((await app.operations.invalid.execute({})).oversized, /256 KB/)
  }
)

test(
  "worker observes a supervised child crash and rejects subsequent writes",
  { timeout: 12000 },
  async (t) => {
    const { app } = await setup(t)
    const result = await app.operations.crash.execute({})
    assert.equal(result.exit.code, 9)
    assert.match(result.error, /已关闭/)
  }
)

test(
  "disabling the plugin stops the worker and supervised child",
  { timeout: 12000 },
  async (t) => {
    const { app, runtime, events } = await setup(t)
    await app.warm()
    const pid = events.get("started")
    assert.ok(pid > 0)
    await runtime.close(() => app.close())
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
    assert.deepEqual(runtime.processes.summary(), [])
    await assert.rejects(
      app.operations.exchange.execute({ text: "late" }),
      /暂停或停止/
    )
  }
)

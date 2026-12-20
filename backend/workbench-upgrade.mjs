import { randomUUID } from "node:crypto"
import { cp, lstat, mkdir, readFile, rename } from "node:fs/promises"
import { join, resolve } from "node:path"
import { replaceJson } from "./atomic-file.mjs"
import { check } from "./plugin-primitives.mjs"

const absent = (error) =>
  error.code === "ENOENT" ? undefined : Promise.reject(error)
const transactionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const buildId = /^[A-Za-z0-9_-]{1,100}$/
const phases = ["backing-up", "ready", "migrating", "validating", "restoring"]
const folders = ["notes", "skills", "sessions"]

export const workbenchDataVersion = 4

export function existingWorkbenchData(directory) {
  const dataDirs = {
    notes: resolve(directory, "notes-workbench"),
    skills: resolve(directory, "skill-workbench"),
    sessions: resolve(directory, "session-workbench"),
  }
  return { dataDirs }
}

async function copyDirectory(source, target) {
  const info = await lstat(source).catch(absent)
  if (!info) return false
  check(
    info.isDirectory() && !info.isSymbolicLink(),
    "工作台数据目录必须为真实目录。"
  )
  await cp(source, target, {
    recursive: true,
    force: false,
    errorOnExist: true,
    filter: async (path) => {
      check(
        !(await lstat(path)).isSymbolicLink(),
        "迁移备份拒绝通过链接复制数据。"
      )
      return true
    },
  })
  return true
}

export function validateUpgradeIntent(intent) {
  check(
    intent &&
      transactionId.test(intent.id) &&
      buildId.test(intent.buildId) &&
      phases.includes(intent.phase) &&
      Number.isSafeInteger(intent.beforeVersion) &&
      Number.isSafeInteger(intent.targetVersion),
    "共享工作台迁移记录损坏，请保留原始目录。"
  )
  return intent
}

export function acceptsWorkbenchData(release, version, mode = "write") {
  if (version === null) return true
  const range = release
    ? mode === "read"
      ? release.readableDataRange
      : release.writableDataRange
    : [workbenchDataVersion, workbenchDataVersion]
  return !!range && version >= range[0] && version <= range[1]
}

export function createWorkbenchUpgradeStore(directory, dataDirs) {
  const backups = join(directory, ".workbench-upgrades")
  const location = async (id) => {
    check(
      typeof id === "string" && transactionId.test(id),
      "工作台备份编号无效。"
    )
    await mkdir(backups, { recursive: true })
    const parent = await lstat(backups)
    check(
      parent.isDirectory() && !parent.isSymbolicLink(),
      "工作台备份根不可为链接。"
    )
    const result = join(backups, id)
    const transaction = await lstat(result).catch(absent)
    check(
      !transaction ||
        (transaction.isDirectory() && !transaction.isSymbolicLink()),
      "工作台备份目录不可为链接。"
    )
    return result
  }

  async function version(target = undefined) {
    // During a directory switch, inspect only the store being replaced.
    if (target && target.module !== "notes") return null
    const file = join(
      target?.directory ?? dataDirs.notes,
      `v${workbenchDataVersion}`,
      "workbench.db"
    )
    const info = await lstat(file).catch(absent)
    if (!info) return null
    check(
      info.isFile() && !info.isSymbolicLink(),
      "工作台版本数据库必须为真实文件。"
    )
    const { DatabaseSync } = await import("node:sqlite")
    const connection = new DatabaseSync(file, { readOnly: true })
    try {
      const value = Number(
        connection.prepare("PRAGMA user_version").get()?.user_version
      )
      check(
        Number.isSafeInteger(value) && value >= 0,
        "无法以只读方式确定工作台数据版本。"
      )
      return value
    } finally {
      connection.close()
    }
  }

  // Only pending transactions from an interrupted installation can need recovery.
  async function complete(intent) {
    const root = await location(intent.id)
    const done = await readFile(join(root, "complete.json"), "utf8").catch(
      absent
    )
    if (!done) return undefined
    const record = JSON.parse(done)
    check(
      record.version === intent.beforeVersion &&
        Array.isArray(record.present) &&
        record.present.every((name) => folders.includes(name)),
      "工作台备份标记损坏。"
    )
    return { root, record }
  }

  async function restore(intent) {
    const finished = await complete(intent)
    check(finished, "工作台备份尚未完成。")
    const { root, record } = finished
    const stage = join(root, "restore")
    const displaced = join(root, "displaced")
    for (const path of [stage, displaced]) {
      await mkdir(path, { recursive: true })
      const info = await lstat(path)
      check(
        info.isDirectory() && !info.isSymbolicLink(),
        "工作台恢复目录不可为链接。"
      )
    }
    const marker = join(stage, "ready.json")
    if (!(await lstat(marker).catch(absent))) {
      // Each copy is published with a rename. A partially copied directory is
      // kept for inspection and a retry uses a fresh staging name.
      for (const name of record.present) {
        const target = join(stage, name)
        if (await lstat(target).catch(absent)) continue
        const incoming = join(stage, `${name}-${randomUUID()}`)
        check(
          await copyDirectory(join(root, "snapshot", name), incoming),
          "恢复快照缺少数据目录。"
        )
        await rename(incoming, target)
      }
      await replaceJson(marker, { prepared: true })
    }
    for (const name of folders) {
      const live = dataDirs[name]
      const old = join(displaced, name)
      const prepared = join(stage, name)
      const exists = await lstat(live).catch(absent)
      const oldExists = await lstat(old).catch(absent)
      const preparedExists = await lstat(prepared).catch(absent)
      if (exists)
        check(
          exists.isDirectory() && !exists.isSymbolicLink(),
          "工作台当前数据目录不可为链接。"
        )
      if (oldExists)
        check(
          oldExists.isDirectory() && !oldExists.isSymbolicLink(),
          "保留的数据目录不可为链接。"
        )
      if (record.present.includes(name)) {
        if (!preparedExists) {
          check(exists, "恢复数据目录缺失。")
          continue
        }
        check(
          preparedExists.isDirectory() && !preparedExists.isSymbolicLink(),
          "恢复快照不可为链接。"
        )
        if (exists) {
          check(!oldExists, "工作台数据目录发生并发变化，恢复暂停。")
          await rename(live, old)
        }
        await rename(prepared, live)
      } else if (exists) {
        check(!oldExists, "工作台数据目录发生并发变化，恢复暂停。")
        await rename(live, old)
      }
    }
    check(
      (await version()) === intent.beforeVersion,
      "恢复后工作台实际数据版本与备份不符。"
    )
  }

  return { version, complete, restore }
}

import { check, samePath, safeError } from "./plugin-primitives.mjs"
import { operationError } from "./operation-issue.mjs"

// A repository is authorized for one development session. Resolve only
// installed identities; never create entries, enable plugins or change data roots.
export class RepositoryDevelopment {
  constructor(host, repository, packages) {
    this.host = host
    this.repository = repository
    this.targets = new Map()
    this.pending = new Map()
    this.originals = new Map()
    this.ready = new Set()
    this.errors = new Map()
    this.stopping = false
    for (const item of packages) {
      const entry = host.entryForIdentity(item.id)
      if (
        !entry?.installed ||
        !entry.backendBuild ||
        entry.backendBuild.standalone ||
        entry.restartRequired ||
        entry.candidateBuildId ||
        entry.incompatibleReason ||
        entry.manifest?.schemaVersion !== 2 ||
        (entry.declaredId || entry.id) !== item.id
      )
        continue
      const linked = entry.development || entry.savedDevelopment
      if (
        linked &&
        !samePath(linked.directory, item.directory) &&
        !samePath(linked.directory, item.webDirectory)
      )
        continue
      // A process-local Pi import cannot be undone at the end of a session.
      if (
        entry.manifest.entries?.pi ||
        (entry.manifest.entries?.app &&
          entry.manifest.appRuntime !== "on-demand-process")
      )
        continue
      this.targets.set(entry, { ...item, repository })
    }
  }

  mode(entry) {
    if (!this.targets.has(entry)) return
    return this.ready.has(entry) ? "active" : "pending"
  }

  start(entry, signal, force = false) {
    const host = this.host
    check(
      !this.stopping && host.repositoryDevelopment === this,
      "仓库开发环境正在切换，请稍后重试。"
    )
    const prior = this.pending.get(entry)
    if (prior) return prior
    check(
      this.targets.has(entry) && entry.enabled && entry.state === "active",
      "该插件未启用或不在当前开发仓库。"
    )
    const expected = {
      generation: entry.generation,
      webGeneration: entry.webGeneration,
      temporary: true,
    }
    const { id, directory, webDirectory, repository } = this.targets.get(entry)
    const record = {
      id,
      directory,
      webDirectory,
      repository,
      dataDirectory: entry.activeDataDirectory,
      applied: entry.development?.applied,
    }
    host.startBuildTask(entry.id, signal, async (lifetime, task) => {
      try {
        const { build } = await host.prepareDevelopment(
          record,
          lifetime,
          task,
          force
        )
        lifetime.throwIfAborted()
        check(
          build.id === record.id &&
            !build.incompatibleReason &&
            !build.standalone &&
            !build.manifest.entries?.pi &&
            (!build.manifest.entries?.app ||
              build.manifest.appRuntime === "on-demand-process"),
          "仓库版本不兼容或需要重启 Moon，已保留原版本。"
        )
        if (entry.development) entry.sessionBuildId = build.buildId
        await host.queuePublication(async () => {
          lifetime.throwIfAborted()
          check(
            !this.stopping &&
              host.repositoryDevelopment === this &&
              host.entries.get(entry.id) === entry &&
              entry.enabled &&
              entry.state === "active",
            "开发环境或插件已变化，请重新打开。"
          )
          host.checkBuildExpectation(
            entry,
            expected.generation,
            expected.webGeneration
          )
          const current = build.manifest.webEntry
            ? entry.webBuild
            : entry.backendBuild
          if (
            current?.buildId === build.buildId &&
            samePath(current.root, build.root)
          )
            return
          const original = {
            backend: entry.backendBuild,
            web: entry.webBuild,
            development: entry.development,
            saved: entry.savedDevelopment,
            declaredId: entry.declaredId,
            dataDirectory: entry.activeDataDirectory,
            error: entry.buildError,
            developmentError: entry.developmentError,
          }
          check(original.backend, "缺少原版本，无法临时切换。")
          const next = { ...record, applied: build.marker }
          try {
            await host.applyDevelopment(entry, next, build, expected, lifetime)
          } finally {
            // A follow-up runtime notification can fail after activation.
            if (entry.development === next && !this.originals.has(entry))
              this.originals.set(entry, original)
          }
        })
        this.ready.add(entry)
        this.errors.delete(entry)
      } catch (error) {
        if (!this.stopping) this.errors.set(entry, safeError(error))
        throw error
      }
    })
    const task = host.packageTasks.get(entry.id)
    this.pending.set(entry, task)
    void task.promise.then(() => {
      this.pending.delete(entry)
      if (!host.closed && host.packageTasks.get(entry.id) === task)
        host.notifyPackageTask(entry, task)
    })
    host.notifyPackageTask(entry, task)
    return task
  }

  async prepare(entry, signal) {
    if (!this.targets.has(entry)) return
    const task = this.start(entry, signal)
    await task.promise
    signal?.throwIfAborted()
    if (task.phase !== "done")
      throw operationError(
        "plugin_build_failed",
        task.error || "开发构建未完成。",
        "retry",
        task.details
      )
    check(
      !this.stopping && this.host.repositoryDevelopment === this,
      "开发环境已变化，请重新打开。"
    )
  }

  async drain() {
    this.stopping = true
    for (const task of this.pending.values()) task.controller?.abort()
    await Promise.all([...this.pending.values()].map((task) => task.promise))
  }

  // The supervisor holds the workbench-wide idle guard here. Check every
  // affected plugin before switching any of them, including non-page plugins.
  async restore() {
    const host = this.host
    for (const entry of this.originals.keys()) {
      const reason = host.buildWaitReason(entry)
      check(!reason, entry.id + " · " + reason)
      check(
        !entry.starting && !entry.stopping && !host.requiresRestart(entry),
        entry.id + " 正在切换，请稍后重试。"
      )
    }
    for (const [entry, original] of this.originals) {
      await host.switchDevelopment(
        entry,
        original.development,
        original.backend,
        {
          temporary: true,
          restore: original,
          generation: entry.generation,
          webGeneration: entry.webGeneration,
        }
      )
      entry.savedDevelopment = original.saved
      entry.declaredId = original.declaredId
      entry.buildError = original.error
      entry.developmentError = original.developmentError
      this.ready.delete(entry)
      this.originals.delete(entry)
    }
  }
}

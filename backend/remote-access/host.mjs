import { WebSocket } from "ws"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { requestContext, withRequestContext } from "../request-context.mjs"
import { operations, validateRequest } from "../contract.mjs"
import { publicFailure } from "../operation-issue.mjs"
import {
  createPluginStorage,
  readLegacyPluginEntry,
} from "../plugin-storage.mjs"
import { createPluginScope } from "../plugin-scope.mjs"
import {
  generateNoiseKeyPair,
  noiseKeyPairFromSecret,
} from "./noise/channel.mjs"
import { NoiseMessageTransport } from "./noise/message-transport.mjs"
import {
  decode,
  encode,
  handshake,
  messageLimit,
  relayUrl,
  remoteOrigin,
  wireVersion,
} from "./connection.mjs"
import { browseDirectories } from "./directories.mjs"
import { uploadOperations } from "./uploads.mjs"
import { createTunnelManager } from "./tunnel.mjs"

// Keep the approved current surface explicit. New contracts require an explicit
// decision here; a conversation prefix must never grant access by itself.
const safeOperations = new Set([
  "bootStatus",
  "list",
  "sessionCatalog",
  "sessionRead",
  "sessionApply",
  "materialPrepare",
  "materialCatalog",
  "materialPreview",
  "materialRestore",
  "materialUpload",
  "workspaceList",
  "workspaceGet",
  "workspaceAdd",
  "workspaceSelect",
  "pluginList",
  "pluginCall",
  "pluginResource",
  "conversationQueueEdit",
  "conversationQueueRemove",
  "conversationQueueMode",
  "conversationQueueDeliver",
  "conversationQueueReceiptRead",
  "conversationQueueItemRead",
  "conversationList",
  "conversationInfo",
  "conversationMarkRead",
  "conversationRename",
  "conversationSetPinned",
  "conversationSetArchived",
  "conversationReceiptRead",
  "conversationSend",
  "conversationRead",
  "conversationStop",
  "conversationSearch",
  "conversationRetry",
  "conversationFollow",
  "conversationPermissionRead",
  "conversationPermissionSet",
  "conversationApprovalReply",
  "conversationCommandRun",
  "conversationCommandRead",
  "conversationFork",
  "conversationCompact",
  "conversationControlRead",
  "conversationCompactCancel",
  "remoteAccessDirectories",
  "remoteAccessUploadStart",
  "remoteAccessUploadChunk",
  "remoteAccessUploadFinish",
  "remoteAccessUploadStatus",
  "remoteAccessUploadDiscard",
])
for (const name of safeOperations)
  if (!Object.hasOwn(operations, name))
    throw new Error(`远程操作合同已变化：${name}不存在，请核对准入清单。`)

export async function activate(host) {
  const origin = remoteOrigin(host.configuration.origin)
  const scope = host.scope ?? createPluginScope().scope
  const fallback =
    host.storage && host.secrets
      ? undefined
      : createPluginStorage(host.directory)
  const storage = host.storage ?? fallback.storage
  const secrets = host.secrets ?? fallback.secrets
  const clientsFile = "clients.json"
  const saved = await storage.readJson(
    clientsFile,
    { clients: [] },
    "受信任设备"
  )
  const valid = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{43}$/.test(id)
  let { group: identity } = await secrets.migrateGroupOnce({
    groupId: "identity",
    legacyFile: "connection.json",
    label: "远程连接",
    async transform(old) {
      if (
        typeof old.serverId !== "string" ||
        !old.serverId ||
        typeof old.secret !== "string" ||
        Buffer.from(old.secret, "base64").length !== 32
      )
        throw new Error("远程连接身份无效，旧文件已保留。")
      if (saved.serverId === undefined) {
        const clients = saved.clients.map((item) => item?.id).filter(valid)
        await storage.writeJson(clientsFile, {
          serverId: old.serverId,
          clients,
        })
        const bound = await storage.readJson(clientsFile, null, "受信任设备")
        if (
          bound?.serverId !== old.serverId ||
          !Array.isArray(bound.clients) ||
          bound.clients.length !== clients.length ||
          !clients.every((id, index) => bound.clients[index] === id)
        ) {
          throw new Error("旧设备绑定写入未确认，远程身份记录已保留。")
        }
        Object.assign(saved, { serverId: old.serverId, clients })
      }
      return { serverId: old.serverId, secret: old.secret }
    },
  })
  if (!identity) {
    identity = {
      serverId: randomUUID(),
      secret: Buffer.from(generateNoiseKeyPair().secretKey).toString("base64"),
    }
    await secrets.setGroup("identity", identity)
  }
  let keys = noiseKeyPairFromSecret(
    Uint8Array.from(Buffer.from(identity.secret, "base64"))
  )
  let trustedClients = new Set(
    saved.serverId === identity.serverId ? saved.clients.filter(valid) : []
  )
  const saveClients = async (ids) => {
    const serverId = identity.serverId
    await storage.writeJson(clientsFile, { serverId, clients: [...ids] })
    if (serverId === identity.serverId) trustedClients = ids
  }
  // 待确认设备仅在内存中：完成握手但未获信任的客户端，供本机页面确认。
  const pendingClients = new Set()
  const profile = JSON.parse(
    await readFile(join(host.dataRoot(), "moon-data.json"), "utf8")
  )
  const peers = new Map(),
    selected = new Map()
  let control,
    heartbeat,
    retryAt = Infinity,
    closed = false,
    online = false,
    attempt = 0,
    lastCloseReason = "",
    issue = "正在连接evework。"
  const recordClose = (reason) => {
    lastCloseReason = reason
    host.diagnostics?.append({
      module: "remote",
      event: "connection.closed",
      level:
        reason === "normal-offline" || reason === "host-closed"
          ? "info"
          : "warn",
      traceId: randomUUID(),
      outcome: "unknown",
      repeatKey: reason,
      error: {
        code: reason,
        errorId: randomUUID().slice(0, 8),
        cause: "远程连接已关闭。",
      },
    })
  }
  const dispatches = new Set()
  const closePeers = (reason = "host-closed") => {
    for (const peer of peers.values()) peer.close(reason)
    peers.clear()
  }
  const status = () => {
    const url = new URL("/moon/", origin)
    url.hash = new URLSearchParams({
      server: identity.serverId,
      key: Buffer.from(keys.publicKey).toString("base64url"),
      gateway: origin,
    }).toString()
    return {
      online,
      issue:
        issue + (lastCloseReason ? `；最近关闭原因：${lastCloseReason}` : ""),
      clients: [...peers.values()].filter((peer) => peer.ready).length,
      url: online ? url.href : "",
    }
  }
  const openPeer = (connectionId) => {
    if (
      closed ||
      !/^conn_[a-f0-9]{32}$/.test(connectionId) ||
      peers.has(connectionId)
    )
      return
    const socket = new WebSocket(
      relayUrl(origin, "server", identity.serverId, connectionId),
      { followRedirects: false, perMessageDeflate: false, maxPayload: 70000 }
    )
    const state = handshake("responder", identity.serverId, keys)
    let channel,
      timer,
      handshakeTimer,
      context,
      lastMessage = Date.now(),
      sending = Promise.resolve(),
      queuedBytes = 0,
      queuedMessages = 0,
      closeReason = ""
    const controllers = new Map()
    const peer = {
      ready: false,
      notifyTrusted: () => {
        if (peer.ready && !closeReason) {
          void send({ type: "trusted" }).catch(() => {
            peer.close("trust-notify-error")
          })
        }
      },
      close: (reason = "normal-offline") => {
        if (closeReason) return
        closeReason = reason
        lastCloseReason = reason
        clearInterval(timer)
        clearTimeout(handshakeTimer)
        channel?.close()
        socket.terminate()
      },
    }
    peers.set(connectionId, peer)
    const send = (value) => {
      const bytes = encode(value)
      if (bytes.length > messageLimit)
        throw new Error("远程结果超过原通道容量。")
      if (
        queuedMessages >= 64 ||
        queuedBytes + bytes.length > messageLimit + 65536
      ) {
        peer.close("backpressure-limit")
        throw new Error("远程接收过慢，通道已关闭。")
      }
      const frames = channel.sealMessage(bytes)
      const size = frames.reduce((sum, frame) => sum + frame.length, 0)
      if (queuedBytes + size > messageLimit + 65536) {
        peer.close("send-queue-full")
        throw new Error("远程发送队列已满，通道已关闭。")
      }
      queuedBytes += size
      queuedMessages += 1
      sending = sending
        .then(async () => {
          for (const frame of frames) {
            if (
              closed ||
              socket.readyState !== WebSocket.OPEN ||
              socket.bufferedAmount + frame.length > 2 * 1024 * 1024
            )
              throw new Error("远程发送中断。")
            await new Promise((resolve, reject) =>
              socket.send(frame, (error) => (error ? reject(error) : resolve()))
            )
          }
        })
        .catch(() => peer.close("send-error"))
        .finally(() => {
          queuedBytes -= size
          queuedMessages -= 1
        })
      return sending
    }
    const dispatch = async (packet) => {
      if (packet?.type === "ping") return send({ type: "pong" })
      if (packet?.type === "pong") return
      if (packet?.type === "plugins-subscribe") {
        peer.notifyPluginChange = () => {
          if (!context || !trustedClients.has(context.clientId)) return
          if (socket.readyState !== WebSocket.OPEN) return
          try {
            void send({ type: "plugins-changed" })
          } catch {
            peer.close("plugin-event-error")
          }
        }
        return
      }
      if (packet?.type === "cancel") {
        controllers.get(packet.id)?.abort()
        return
      }
      if (
        packet?.type !== "rpc" ||
        !/^[a-f0-9-]{36}$/.test(packet.id || "") ||
        typeof packet.operation !== "string" ||
        controllers.has(packet.id) ||
        controllers.size >= 64
      )
        throw new Error("远程请求无效。")
      // 设备允许表：每次请求实时核对；待确认设备保持连接但拿不到任何操作。
      if (!trustedClients.has(context.clientId))
        throw new Error(
          "forbidden：此设备尚未受信任，请在 Moon 本机远程访问页确认。"
        )
      const controller = new AbortController()
      controller.readOnly =
        [
          "conversationRead",
          "conversationFollow",
          "conversationList",
          "conversationInfo",
          "conversationReceiptRead",
          "conversationQueueReceiptRead",
          "conversationPermissionRead",
          "conversationCommandRead",
          "conversationControlRead",
          "workspaceList",
          "workspaceGet",
          "sessionCatalog",
          "sessionRead",
          "materialCatalog",
          "materialPreview",
          "pluginList",
          "bootStatus",
          "list",
        ].includes(packet.operation) ||
        (packet.operation === "pluginCall" &&
          host.cancelPluginCallOnDisconnect?.(packet.input))
      controllers.set(packet.id, controller)
      try {
        if (!safeOperations.has(packet.operation))
          throw new Error("forbidden：此操作仅本机可用。")
        validateRequest(packet.operation, packet.input)
        const result = await withRequestContext(context, async () => {
          const value = await host.dispatch(
            packet.operation,
            packet.input,
            controller.signal
          )
          if (
            packet.operation === "workspaceSelect" ||
            packet.operation === "workspaceAdd"
          ) {
            selected.set(context.clientId, value.id)
            return value
          }
          if (packet.operation === "workspaceList")
            return {
              ...value,
              selectedId: selected.get(context.clientId) || null,
            }
          if (packet.operation === "list")
            return value.map((connection) => ({
              ...connection,
              headers: "{}",
              endpoint: "",
              environmentVariable: "",
              apiKey: "",
            }))
          return value
        })
        if (socket.readyState === WebSocket.OPEN)
          await send({ type: "result", id: packet.id, result })
      } catch (error) {
        if (socket.readyState === WebSocket.OPEN)
          await send({
            type: "result",
            id: packet.id,
            ...publicFailure(error, packet.operation),
          })
      } finally {
        controllers.delete(packet.id)
      }
    }
    socket.on("open", () => {
      handshakeTimer = setTimeout(() => peer.close("handshake-timeout"), 15000)
    })
    socket.on("error", () => peer.close("socket-error"))
    socket.on("message", (bytes, binary) => {
      try {
        if (!binary) throw new Error("Noise需要二进制帧。")
        lastMessage = Date.now()
        const frame = Uint8Array.from(bytes)
        if (!channel) {
          state.readMessage(frame)
          if (!state.complete) socket.send(state.writeMessage())
          if (state.complete) {
            const result = state.finish()
            channel = new NoiseMessageTransport(result.transport)
            const clientId = Buffer.from(result.remoteStaticPublicKey).toString(
              "base64url"
            )
            if (!trustedClients.has(clientId)) pendingClients.add(clientId)
            context = Object.freeze({
              source: "remote",
              clientId,
              connectionId,
              profileId: profile.dataSetId,
              foreground: true,
            })
            peer.clientId = clientId
            peer.ready = true
            host.emit?.("state-changed", {})
            clearTimeout(handshakeTimer)
            void send({
              type: "ready",
              pluginEvents: true,
              version: wireVersion,
              profileId: profile.dataSetId,
              trusted: trustedClients.has(clientId),
              clientId,
            })
            timer = setInterval(() => {
              try {
                if (Date.now() - lastMessage > 35000) peer.close("idle-timeout")
                else void send({ type: "ping" })
              } catch {
                peer.close("heartbeat-error")
              }
            }, 10000)
          }
        } else {
          const plaintext = channel.openFrame(frame)
          if (plaintext) {
            const packet = decode(plaintext)
            plaintext.fill(0)
            if (closed || host.accepting?.() === false) return
            const pending = dispatch(packet).catch(() =>
              peer.close("dispatch-error")
            )
            dispatches.add(pending)
            void pending.finally(() => dispatches.delete(pending))
          }
        }
      } catch (error) {
        peer.close(
          error?.code === "handshake_failed"
            ? "authentication-failed"
            : "protocol-error"
        )
      }
    })
    socket.on("close", () => {
      if (!closeReason) recordClose("normal-offline")
      clearInterval(timer)
      clearTimeout(handshakeTimer)
      channel?.close()
      if (peers.get(connectionId) === peer) peers.delete(connectionId)
      if (context) {
        selected.delete(context.clientId)
        host.emit?.("state-changed", {})
      }
      for (const controller of controllers.values())
        if (controller.readOnly) controller.abort()
      // Accepted Agent work owns its original lifecycle. Disconnect ends reads,
      // never launches a replay or cancels the host's accepted run.
    })
  }
  const connect = () => {
    retryAt = Infinity
    if (closed || scope.isClosed()) return
    const socket = new WebSocket(
      relayUrl(origin, "server", identity.serverId),
      { followRedirects: false, maxPayload: 2048 }
    )
    control = socket
    let lastPong = Date.now(),
      controlReason = ""
    socket.on("open", () => {
      if (closed || control !== socket) return socket.terminate()
      online = true
      issue = "已连接evework"
      attempt = 0
      host.emit?.("state-changed", {})
      heartbeat = setInterval(() => {
        if (closed || control !== socket) return
        try {
          if (Date.now() - lastPong > 35000) {
            controlReason = "control-idle-timeout"
            socket.terminate()
          } else
            socket.send(JSON.stringify({ type: "ping", nonce: randomUUID() }))
        } catch {
          controlReason = "control-heartbeat-error"
          clearInterval(heartbeat)
          socket.terminate()
        }
      }, 10000)
    })
    socket.on("message", (data) => {
      if (closed || control !== socket) return
      try {
        const frame = JSON.parse(data.toString())
        if (frame.type === "pong") lastPong = Date.now()
        else if (frame.type === "connected") openPeer(frame.connectionId)
        else if (frame.type === "disconnected")
          peers.get(frame.connectionId)?.close()
        else if (frame.type === "sync" && Array.isArray(frame.connectionIds)) {
          closePeers()
          for (const id of frame.connectionIds) openPeer(id)
        } else {
          controlReason = "control-protocol-error"
          socket.terminate()
        }
      } catch {
        controlReason = "control-protocol-error"
        socket.terminate()
      }
    })
    socket.on("error", () => {
      controlReason ||= "control-socket-error"
    })
    socket.on("close", () => {
      if (closed || control !== socket) return
      clearInterval(heartbeat)
      closePeers("control-offline")
      recordClose(controlReason || "control-offline")
      online = false
      issue = "连接已中断；正在重新连接，主机已接受的任务继续。"
      host.emit?.("state-changed", {})
      retryAt = Date.now() + Math.min(30000, 500 * 2 ** Math.min(attempt++, 6))
    })
  }
  function close() {
    if (closed) return

    closed = true
    stopRetry()
    online = false
    retryAt = Infinity
    clearInterval(heartbeat)
    closePeers()
    control?.terminate()
    keys.secretKey.fill(0)
  }
  // Scope timers only run while active. A disconnect during resume keeps
  // its deadline and is picked up once the host accepts work again.
  const stopRetry = scope.setInterval(() => {
    if (Date.now() >= retryAt) connect()
  }, 500)
  scope.onDispose(close)
  scope.onResume(() => {
    if (!control || control.readyState === WebSocket.CLOSED) connect()
  })
  connect()
  const devicesSnapshot = () => {
    const onlineClients = new Set()
    for (const peer of peers.values()) {
      if (peer.ready) onlineClients.add(peer.clientId)
    }
    return {
      items: [
        ...[...pendingClients].map((id) => ({
          id,
          state: "pending",
          online: onlineClients.has(id),
        })),
        ...[...trustedClients].map((id) => ({
          id,
          state: "trusted",
          online: onlineClients.has(id),
        })),
      ],
    }
  }
  let changes = Promise.resolve()
  const serialize =
    (action) =>
    (...args) => {
      const pending = changes.then(() => {
        scope.guard()
        return action(...args)
      })
      changes = pending.catch(() => {})
      return pending
    }
  return {
    serverId: () => identity.serverId,
    notifyPluginChange() {
      for (const peer of peers.values()) peer.notifyPluginChange?.()
    },
    operations: {
      ...uploadOperations(host),
      connection: {
        execute: async () => ({ value: status() }),
      },
      clients: {
        execute: async () => ({ value: devicesSnapshot() }),
      },
      trust: {
        execute: serialize(async (input) => {
          const id = String(input?.id || "")
          if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error("设备标识无效。")
          if (!pendingClients.has(id))
            throw new Error("该设备不在待确认列表中。")
          const next = new Set(trustedClients)
          next.add(id)
          await saveClients(next)
          pendingClients.delete(id)
          for (const peer of peers.values())
            if (peer.ready && peer.clientId === id) peer.notifyTrusted?.()
          host.emit?.("state-changed", {})
          return { value: devicesSnapshot() }
        }),
      },
      forget: {
        execute: serialize(async (input) => {
          const id = String(input?.id || "")
          if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error("设备标识无效。")
          if (!trustedClients.has(id) && !pendingClients.has(id))
            throw new Error("该设备不在信任列表中。")
          const next = new Set(trustedClients)
          next.delete(id)
          await saveClients(next)
          pendingClients.delete(id)
          // 未信任即断开；再次连接需重新本机确认。
          for (const peer of peers.values())
            if (peer.ready && peer.clientId === id) peer.close()
          host.emit?.("state-changed", {})
          return { value: devicesSnapshot() }
        }),
      },
      directories: {
        execute: async (input, _context, signal) => ({
          value: await browseDirectories(input.path, signal),
        }),
      },
      reset: {
        execute: serialize(async () => {
          const nextKeys = generateNoiseKeyPair()
          const nextIdentity = {
            serverId: randomUUID(),
            secret: Buffer.from(nextKeys.secretKey).toString("base64"),
          }
          await secrets.setGroup("identity", nextIdentity)
          // 重置身份即清空允许表：所有设备需凭新链接重新本机确认。
          trustedClients.clear()
          pendingClients.clear()
          retryAt = Infinity
          clearInterval(heartbeat)
          closePeers()
          const previous = control
          control = undefined
          previous?.terminate()
          keys.secretKey.fill(0)
          keys = nextKeys
          identity = nextIdentity
          await saveClients(new Set())
          selected.clear()
          online = false
          issue = "原连接已重置，正在建立新连接。"
          host.emit?.("state-changed", {})
          connect()
          return { value: status() }
        }),
      },
    },
    status: () =>
      issue + (lastCloseReason ? `；最近关闭原因：${lastCloseReason}` : ""),
    async close() {
      close()
      await Promise.allSettled(dispatches)
    },
  }
}

export function createRemoteAccessService(dataDir, ports) {
  const directory = join(dataDir, "plugins", "remote-access")
  const settingsFile = "settings.json"
  let storage
  let settings
  let instance
  let starting
  let closed = false
  let scopeOwner
  let paused = false
  let tunnel

  const ensureTunnel = async () => {
    await loadSettings()
    tunnel ??= createTunnelManager({
      storage: storage.storage,
      secrets: storage.secrets,
      mcpGatewayStatus:
        ports.mcpGatewayStatus ??
        (async () => ({
          url: "http://127.0.0.1:19826/mcp",
          running: false,
          enabled: false,
        })),
      getContext: () => ({
        enabled: Boolean(settings?.enabled && instance),
        origin: settings?.origin || "",
        serverId: instance?.serverId?.() || "",
      }),
      onStatusChange: () => {
        if (closed) return
        ports.notify?.({
          operation: "$notify",
          event: {
            type: "remote-access-event",
            event: "state-changed",
            payload: {},
          },
        })
      },
    })
    return tunnel
  }

  const loadSettings = async () => {
    await mkdir(directory, { recursive: true })
    storage ??= createPluginStorage(directory)
    if (!settings) {
      let saved = await storage.storage.readJson(settingsFile, null, "远程访问")
      if (!saved) {
        const legacy = await readLegacyPluginEntry(dataDir, "remote-access")
        saved = {
          enabled: legacy?.enabled === true,
          origin: legacy
            ? (JSON.parse(legacy.configuration ?? "{}")?.origin ??
              "http://127.0.0.1:3000")
            : "",
          revision: 0,
        }
      }
      settings ??= {
        enabled: saved.enabled === true,
        origin: typeof saved.origin === "string" ? saved.origin : "",
        revision: Number.isSafeInteger(saved.revision) ? saved.revision : 0,
      }
    }
    return settings
  }

  const startInstance = async () => {
    if (paused) throw new Error("远程访问正在维护。")
    if (closed) throw new Error("远程访问服务已关闭。")
    if (instance) return instance
    starting ??= (async () => {
      const current = await loadSettings()
      if (!current.enabled) return undefined
      scopeOwner = createPluginScope()
      const created = await activate({
        directory,
        configuration: { origin: current.origin },
        ...storage,
        scope: scopeOwner.scope,
        accepting: () => !closed && !paused,
        cancelPluginCallOnDisconnect: ports.cancelPluginCallOnDisconnect,
        dispatch: ports.dispatch,
        dataRoot: () => dataDir,
        materials: ports.materials,
        sessions: ports.sessions,
        workspaces: ports.workspaces,
        diagnostics: ports.diagnostics,
        logs: ports.logs,
        emit: (event, payload) => {
          if (closed) return
          ports.notify?.({
            operation: "$notify",
            event: { type: "remote-access-event", event, payload },
          })
        },
      })
      instance = created
      void ensureTunnel()
        .then((t) => t.sync())
        .catch(() => {})
      return created
    })().finally(() => {
      starting = undefined
    })
    return starting
  }

  const stopInstance = async () => {
    await starting?.catch(() => {})
    const current = instance
    instance = undefined
    if (current) await current.close()
    if (scopeOwner) {
      scopeOwner.transition("closing")
      await scopeOwner.run("dispose")
      scopeOwner = undefined
    }
    await tunnel?.sync().catch(() => {})
  }

  const ensureActive = async () => {
    const active = await startInstance()
    if (!active) throw new Error("远程访问未启用。")
    return active
  }

  const run = async (op, input, signal) => {
    const active = await ensureActive()
    const { value } = await active.operations[op].execute(
      input,
      requestContext(),
      signal
    )
    return value
  }

  const api = {
    initialize: () => startInstance(),
    async status() {
      const current = await loadSettings()
      if (current.enabled) await startInstance().catch(() => {})
      const conn = instance
        ? (await instance.operations.connection.execute({}, undefined)).value
        : {
            online: false,
            issue: current.enabled ? "正在连接…" : "远程访问已停用",
            clients: 0,
            url: "",
          }
      return {
        enabled: current.enabled,
        origin: current.origin,
        revision: current.revision,
        ...conn,
      }
    },
    async configure(input) {
      const current = await loadSettings()
      if (input.revision !== current.revision)
        throw new Error("远程访问配置已变化，请重新读取。")
      const next = {
        enabled:
          typeof input.enabled === "boolean" ? input.enabled : current.enabled,
        origin:
          typeof input.origin === "string"
            ? input.origin.trim()
            : current.origin,
        revision: current.revision + 1,
      }
      if (next.enabled || next.origin) {
        next.origin = remoteOrigin(next.origin)
      }
      await storage.storage.updateJson(
        settingsFile,
        current,
        input.revision,
        () => next
      )
      settings = next
      await stopInstance()
      if (next.enabled) await startInstance()
      return this.status()
    },
    connection: (signal) => run("connection", {}, signal),
    async reset(signal) {
      tunnel?.disconnect("identity reset")
      try {
        return await run("reset", {}, signal)
      } finally {
        await tunnel?.sync()
      }
    },
    clients: (signal) => run("clients", {}, signal),
    trust: (id, signal) => run("trust", { id }, signal),
    forget: (id, signal) => run("forget", { id }, signal),
    directories: (path, signal) => run("directories", { path }, signal),
    uploadReservations: (signal) => run("uploadReservations", {}, signal),
    uploadIsolate: (input, signal) => run("uploadIsolate", input, signal),
    uploadStart: (input, signal) => run("uploadStart", input, signal),
    uploadChunk: (input, signal) => run("uploadChunk", input, signal),
    uploadFinish: (input, signal) => run("uploadFinish", input, signal),
    uploadStatus: (input, signal) => run("uploadStatus", input, signal),
    uploadDiscard: (input, signal) => run("uploadDiscard", input, signal),
    tunnelStatus: async () => (await ensureTunnel()).status(),
    tunnelConfigureMcp: async (input) =>
      (await ensureTunnel()).configureMcp(input),
    tunnelSaveMount: async (input) => (await ensureTunnel()).saveMount(input),
    tunnelRemoveMount: async (input) =>
      (await ensureTunnel()).removeMount(input),
  }
  const admitted = new Set()
  const guarded = /** @type {typeof api} */ (
    Object.fromEntries(
      Object.entries(api).map(([name, action]) => [
        name,
        (...args) => {
          if (paused || closed)
            return Promise.reject(new Error("远程访问正在维护或关闭。"))
          const pending = Promise.resolve().then(() => action.apply(api, args))
          admitted.add(pending)
          pending.then(
            () => admitted.delete(pending),
            () => admitted.delete(pending)
          )
          return pending
        },
      ])
    )
  )
  return {
    ...guarded,
    notifyPluginChange: () => instance?.notifyPluginChange?.(),
    async quiesce() {
      paused = true
      await Promise.allSettled(admitted)
      await stopInstance()
    },
    async resume() {
      if (!paused) return
      paused = false
      try {
        await startInstance()
      } catch (error) {
        paused = true
        throw error
      }
    },
    async close() {
      closed = true
      await Promise.allSettled(admitted)
      tunnel?.close()
      await stopInstance()
    },
  }
}

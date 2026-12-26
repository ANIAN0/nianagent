// @ts-check
import { WebSocket } from "ws"
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { Buffer } from "node:buffer"

const SERVICE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const INLINE_LIMIT = 16 * 1024
const INLINE_QUEUE_LIMIT = 256 * 1024
const MAX_CHUNK_BYTES = 64 * 1024
// Keep base64 messages within the cloud's 1 MiB tunnel frame.
const WS_MESSAGE_LIMIT = 512 * 1024
const WS_QUEUE_LIMIT = 4 * 1024 * 1024
const MAX_REWRITE_BYTES = 8 * 1024 * 1024
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000]
const TUNNEL_COOKIE_NAME = "moon_tunnel_key"
const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "forwarded",
  "proxy-authorization",
  "accept-encoding",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "proxy-connection",
  "content-length",
  "x-tunnel-token",
])

/** @param {string} path @param {string} prefix */
function underPrefix(path, prefix) {
  return (
    path === prefix ||
    path.startsWith(prefix + "/") ||
    path.startsWith(prefix + "?") ||
    path.startsWith(prefix + "#")
  )
}

/** Map the local application's base directory onto its public mount.
 * @param {string} rawUrl
 * @param {string} basePath
 * @param {URL} [target]
 */
export function rewriteRootPath(rawUrl, basePath, target) {
  if (!basePath) return rawUrl
  let path = rawUrl
  if (target && /^(?:https?:)?\/\//i.test(path)) {
    const url = URL.parse(path, target)
    if (
      !url ||
      url.username ||
      url.password ||
      url.protocol !== target.protocol ||
      url.port !== target.port ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      return rawUrl
    path = url.pathname + url.search + url.hash
  }
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    underPrefix(path, basePath)
  )
    return path
  const local = target?.pathname.replace(/\/+$/, "")
  if (local && underPrefix(path, local)) path = path.slice(local.length)
  return basePath + (path.startsWith("/") ? path : "/" + path)
}

/**
 * Rewrites root-absolute `url(...)` and `@import` references inside CSS text.
 * @param {string} css
 * @param {string} basePath
 * @param {URL} [target]
 * @returns {string}
 */
export function rewriteCssText(css, basePath, target) {
  if (!basePath || !css) return css
  return css
    .replace(
      /url\(\s*(['"]?)((?:https?:\/\/|\/)[^)'"\s]+)\1\s*\)/gi,
      (_, quote, urlPath) =>
        `url(${quote}${rewriteRootPath(urlPath, basePath, target)}${quote})`
    )
    .replace(
      /(@import\s+['"])((?:https?:\/\/|\/)[^'"]+)(['"])/gi,
      (_, pre, urlPath, post) =>
        `${pre}${rewriteRootPath(urlPath, basePath, target)}${post}`
    )
}

/**
 * Builds a synchronous client-side shim that prefixes root-absolute fetch/XHR/DOM/history/navigation URLs.
 * @param {string} basePath
 * @param {URL} [target]
 * @returns {string}
 */
function buildTunnelRuntimeShim(basePath, target) {
  const settings = JSON.stringify([
    basePath,
    target?.origin,
    target?.pathname.replace(/\/+$/, ""),
  ]).replaceAll("<", "\\u003c")
  const script =
    "(function(){var [B,O,L]=" +
    settings +
    ";" +
    String.raw`
function mounted(path,base){
  return base && (path===base || path.startsWith(base+"/") || path.startsWith(base+"?") || path.startsWith(base+"#"))
}
function prefix(path){
  if(mounted(path,B))return path;
  if(mounted(path,L))path=path.slice(L.length);
  return B+(path.startsWith("/")?path:"/"+path);
}
function p(u){
  if(u instanceof URL)u=u.href;
  if(typeof u!=="string")return u;
  if(u.startsWith("/")&&!u.startsWith("//"))return prefix(u);
  try{
    var loc=window.location,x=new URL(u,loc.href);
    if(!/^https?:$/.test(x.protocol))return u;
    if(x.origin===O || (x.origin===loc.origin&&!mounted(x.pathname,B))){
      return loc.origin+prefix(x.pathname+x.search+x.hash);
    }
  }catch(e){}
  return u;
}
if(typeof window.WebSocket==="function"){
  window.WebSocket=new Proxy(window.WebSocket,{
    construct(ctor,args,newTarget){
      const url=new URL(args[0],document.baseURI);
      const loc=window.location;
      const local=new URL(O||loc.origin);
      const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&url.port===local.port;
      if(["ws:","wss:","http:","https:"].includes(url.protocol)&&
        (url.host===loc.host||loopback)&&!url.username&&!url.password){
        args[0]=(loc.protocol==="https:"?"wss://":"ws://")+loc.host+prefix(url.pathname+url.search+url.hash);
      }
      return Reflect.construct(ctor,args,newTarget);
    }
  });
}
var f=window.fetch;if(typeof f==="function"){window.fetch=function(i,n){if(typeof i==="string"||(typeof URL!=="undefined"&&i instanceof URL)){i=p(i);}else if(typeof Request!=="undefined"&&i instanceof Request){var r=p(i.url);if(r!==i.url){i=new Request(r,i);}}return f.call(this,i,n);};}if(typeof XMLHttpRequest!=="undefined"){var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);if(a.length>1)a[1]=p(u);return xo.apply(this,a);};}if(typeof history!=="undefined"){["pushState","replaceState"].forEach(function(k){var orig=history[k];if(typeof orig==="function"){history[k]=function(s,t,u){return orig.call(this,s,t,p(u));};}});}
// Webpack assigns a TrustedScriptURL to script.src. Keep the policy private
// and never upgrade a caller-provided string to a trusted value.
var scriptPolicy;
function scriptSource(value){
  if(typeof value==="string" || value instanceof URL)return p(value);
  var tt=window.trustedTypes;
  if(!tt || typeof tt.isScriptURL!=="function" || !tt.isScriptURL(value))return value;
  try{
    var raw=window.TrustedScriptURL.prototype.toString.call(value);
    var mapped=p(raw);
    if(mapped===raw)return value;
    if(scriptPolicy===undefined){
      scriptPolicy=null;
      scriptPolicy=tt.createPolicy("moon-tunnel-script-url",{
        createScriptURL:function(path){
          var url=new URL(path,window.location.href);
          if(url.origin!==window.location.origin || !mounted(url.pathname,B)){
            throw new TypeError("Script URL outside tunnel mount");
          }
          return url.href;
        }
      });
    }
    if(scriptPolicy)return scriptPolicy.createScriptURL(mapped);
  }catch(e){
    // A page's CSP may disallow the tunnel policy. Preserve the original type.
  }
  return value;
}
if(typeof Element!=="undefined"){
  var sa=Element.prototype.setAttribute;
  Element.prototype.setAttribute=function(k,v){
    if(typeof k==="string" && /^(src|href|action|poster|formaction)$/i.test(k)){
      if(/^src$/i.test(k) && typeof HTMLScriptElement!=="undefined" && this instanceof HTMLScriptElement){
        v=scriptSource(v);
      }else if(typeof v==="string")v=p(v);
    }
    return sa.call(this,k,v);
  };
}
function patchUrlProperty(name,key,rewrite){
  var C=window[name];
  if(!C || !C.prototype)return;
  var d=Object.getOwnPropertyDescriptor(C.prototype,key);
  if(d && d.set && d.configurable){
    Object.defineProperty(C.prototype,key,{
      configurable:true,enumerable:d.enumerable,get:d.get,
      set:function(v){return d.set.call(this,rewrite(v));}
    });
  }
}
patchUrlProperty("HTMLScriptElement","src",scriptSource);
[["HTMLImageElement","src"],["HTMLMediaElement","src"],["HTMLSourceElement","src"],["HTMLIFrameElement","src"],["HTMLTrackElement","src"],["HTMLInputElement","src"],["HTMLVideoElement","poster"],["HTMLLinkElement","href"],["HTMLAnchorElement","href"],["HTMLAreaElement","href"],["HTMLFormElement","action"],["HTMLInputElement","formAction"],["HTMLButtonElement","formAction"]].forEach(function(pair){
  patchUrlProperty(pair[0],pair[1],p);
});
if(typeof EventSource!=="undefined"){var ES=window.EventSource;window.EventSource=function(u,c){return new ES(p(u),c);};window.EventSource.prototype=ES.prototype;}if(typeof window.open==="function"){var wo=window.open;window.open=function(){var a=Array.prototype.slice.call(arguments);if(a.length>0)a[0]=p(a[0]);return wo.apply(this,a);};}if(typeof navigator!=="undefined"&&typeof navigator.sendBeacon==="function"){var sb=navigator.sendBeacon;navigator.sendBeacon=function(u,d){return sb.call(this,p(u),d);};}})();`
  return `<script data-moon-tunnel-shim="1">${script}</script>`
}

/** Native imports bypass fetch. Keep already-mounted relative imports unchanged.
 * @param {string} html
 * @param {string} basePath
 * @param {URL} [target]
 */
function mountModuleImports(html, basePath, target) {
  const prefix = basePath.replace(/\/+$/, "") + "/"
  const imports = { "/": prefix, [prefix]: prefix }
  if (target) {
    const local = target.pathname.replace(/\/+$/, "") + "/"
    imports[local] = prefix
    imports[target.origin + "/"] = prefix
    imports[target.origin + local] = prefix
  }
  const serialize = (map) => JSON.stringify(map).replaceAll("<", "\\u003c")
  let fallback = `<script type="importmap" data-moon-tunnel-importmap="1">${serialize({ imports })}</script>`
  if (!/importmap/i.test(html)) return { html, fallback }

  const isRecord = (value) =>
    value && typeof value === "object" && !Array.isArray(value)
  const rewrite = (path) => rewriteRootPath(path, basePath, target)
  const addresses = (map) =>
    Object.fromEntries(
      Object.entries(map).map(([key, value]) => [
        key,
        typeof value === "string" ? rewrite(value) : value,
      ])
    )
  // Only merge defaults before the first module. Preserve the site's explicit
  // mappings, including null blocks, and leave invalid maps to the browser.
  let beforeModule = true
  html = html.replace(
    /<!--[\s\S]*?-->|(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi,
    (tag, open, body, close) => {
      const type = open
        ?.match(/\stype\s*=\s*(["']?)(module|importmap)\1(?=\s|>)/i)?.[2]
        .toLowerCase()
      if (type === "module") beforeModule = false
      if (type !== "importmap") return tag
      let map
      try {
        map = JSON.parse(body)
      } catch {
        return tag
      }
      if (!isRecord(map) || ("imports" in map && !isRecord(map.imports)))
        return tag
      if (map.imports) map.imports = addresses(map.imports)
      if (isRecord(map.scopes))
        map.scopes = Object.fromEntries(
          Object.entries(map.scopes).map(([key, scope]) => [
            rewrite(key),
            isRecord(scope) ? addresses(scope) : scope,
          ])
        )
      if (beforeModule && fallback) {
        map.imports = { ...imports, ...map.imports }
        fallback = ""
      }
      return open + serialize(map) + close
    }
  )
  return { html, fallback }
}

/**
 * Rewrites root-absolute asset/link attributes in HTML and injects the import map and runtime shim in `<head>`.
 * @param {string} html
 * @param {string} basePath
 * @param {URL} [target]
 * @returns {string}
 */
export function rewriteHtmlText(html, basePath, target) {
  if (!basePath || !html) return html
  let out = html
    .replace(
      /\b(src|href|action|poster|formaction)\s*=\s*(["'])((?:https?:\/\/|\/)[^"']*)\2/gi,
      (_, attr, quote, urlPath) =>
        `${attr}=${quote}${rewriteRootPath(urlPath, basePath, target)}${quote}`
    )
    .replace(/\bsrcset\s*=\s*(["'])([^"']+)\1/gi, (_, quote, srcset) => {
      if (/data:/i.test(srcset)) return _
      const rewritten = srcset
        .split(",")
        .map((part) => {
          const trimmed = part.trim()
          if (!trimmed) return part
          const spaceIdx = trimmed.search(/\s/)
          if (spaceIdx === -1) return rewriteRootPath(trimmed, basePath, target)
          const urlPart = trimmed.slice(0, spaceIdx)
          const rest = trimmed.slice(spaceIdx)
          return `${rewriteRootPath(urlPart, basePath, target)}${rest}`
        })
        .join(", ")
      return `srcset=${quote}${rewritten}${quote}`
    })
    .replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_, open, css, close) =>
        `${open}${rewriteCssText(css, basePath, target)}${close}`
    )

  const modules = mountModuleImports(out, basePath, target)
  out = modules.html
  const shim = buildTunnelRuntimeShim(basePath, target) + modules.fallback
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (tag) => `${tag}${shim}`)
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (tag) => `${tag}<head>${shim}</head>`)
  } else {
    out = `${shim}${out}`
  }
  return out
}

/**
 * Validates that a local tunnel target URL is strictly loopback HTTP.
 * @param {string} rawUrl
 * @returns {string}
 */
export function validateLoopbackTarget(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : ""
  if (!trimmed) throw new Error("请填写本地服务地址。")
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new Error("本地服务地址格式无效。", { cause: error })
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
  ) {
    throw new Error(
      "本地挂载仅支持回环 HTTP 地址（如 http://127.0.0.1:3000）。"
    )
  }
  const path =
    parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")
  return `${parsed.origin}${path}`
}

/**
 * @param {string} origin
 * @param {string} serverId
 * @returns {string}
 */
export function tunnelConnectUrl(origin, serverId) {
  const url = new URL("/moon/tunnel/v1/connect", origin)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.search = new URLSearchParams({ serverId }).toString()
  return url.href
}

/**
 * Buffer only documents that need URL rewriting. On overflow replay the
 * original prefix once, then pull directly from the upstream reader.
 * @param {ReadableStream<Uint8Array<ArrayBuffer>>} body
 * @param {Record<string,string[]>} headers
 * @param {(text: string) => string} rewrite
 * @param {AbortSignal} signal
 * @returns {Promise<ReadableStream<Uint8Array<ArrayBuffer>>>}
 */
async function rewriteDocument(body, headers, rewrite, signal) {
  const reader = body.getReader()
  /** @type {Uint8Array<ArrayBuffer>[]} */
  const chunks = []
  let size = 0
  try {
    while (size <= MAX_REWRITE_BYTES) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.length
    }
  } finally {
    reader.releaseLock()
  }
  signal.throwIfAborted()
  if (size > MAX_REWRITE_BYTES) {
    // Hand the unlocked remainder to pipeThrough. It owns cancellation,
    // backpressure and lock release after the buffered prefix.
    return body.pipeThrough(
      new TransformStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
          chunks.length = 0
        },
      }),
      { signal }
    )
  }
  const output = Buffer.from(rewrite(Buffer.concat(chunks).toString("utf8")))
  delete headers.etag
  delete headers["last-modified"]
  delete headers["content-md5"]
  delete headers["content-digest"]
  headers["content-length"] = [String(output.length)]
  return new Blob([output]).stream()
}

/** @param {string} value */
function acceptsGzip(value) {
  return value.split(",").some((item) => {
    const [coding, ...params] = item
      .trim()
      .toLowerCase()
      .split(/\s*;\s*/)
    if (coding !== "gzip") return false
    return params.every((param) => {
      const quality = /^q\s*=\s*(\d+(?:\.\d+)?)$/.exec(param)
      return quality && Number(quality[1]) > 0 && Number(quality[1]) <= 1
    })
  })
}

/**
 * @param {string} origin
 * @param {string} serverId
 * @param {string} serviceName
 * @returns {string}
 */
export function tunnelPublicUrl(origin, serverId, serviceName) {
  if (!origin || !serverId) return ""
  const base = `${origin.replace(/\/+$/, "")}/moon/t/${encodeURIComponent(serverId)}/${encodeURIComponent(serviceName)}`
  return serviceName === "mcp" ? base : `${base}/`
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeEqual(a, b) {
  if (!a || !b) return false
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

// Keep the exact wire encoding and ordering of unrelated (possibly signed) parameters.
/**
 * @param {string} path
 * @param {{ builtIn: boolean, accessToken?: string }} mount
 */
function splitMountQuery(path, mount) {
  const start = path.indexOf("?")
  let queryKey = ""
  if (start < 0) return { effectivePath: path, queryKey }
  const keep = path
    .slice(start + 1)
    .split("&")
    .filter((pair) => {
      const [name, value] =
        new URLSearchParams(pair).entries().next().value ?? []
      if (!mount.builtIn && name === "__moon_key") {
        if (value && safeEqual(value, mount.accessToken || "")) queryKey = value
        return false
      }
      if (
        (name === "key" || name === "token") &&
        value &&
        (mount.builtIn || safeEqual(value, mount.accessToken || ""))
      ) {
        if (!queryKey || name === "key") queryKey = value
        return false
      }
      return true
    })
  return {
    effectivePath:
      path.slice(0, start) + (keep.length ? "?" + keep.join("&") : ""),
    queryKey,
  }
}

/**
 * @param {string} hostToken
 * @param {string} serviceName
 * @param {string} accessToken
 * @returns {string}
 */
export function signMountCookie(hostToken, serviceName, accessToken) {
  return createHmac("sha256", hostToken)
    .update(`${serviceName}:${accessToken}`)
    .digest("base64url")
}

/**
 * @param {Record<string, string[]>} headers
 * @param {string} name
 * @returns {string}
 */
function getHeader(headers, name) {
  const target = name.toLowerCase()
  for (const [k, vals] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target && Array.isArray(vals) && vals.length) {
      return vals[0]
    }
  }
  return ""
}

/**
 * @param {string} cookieHeader
 * @returns {Map<string, string>}
 */
function parseCookies(cookieHeader) {
  const map = new Map()
  if (!cookieHeader) return map
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    if (key) map.set(key, val)
  }
  return map
}

/**
 * Strips our internal tunnel cookie before forwarding to the local service.
 * @param {string} cookieHeader
 * @returns {string}
 */
function stripTunnelCookie(cookieHeader) {
  if (!cookieHeader) return ""
  return cookieHeader
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${TUNNEL_COOKIE_NAME}=`))
    .join("; ")
}

/**
 * @param {string} value
 * @param {string} mountBasePath
 * @param {boolean} secure
 * @returns {string}
 */
function buildTunnelSetCookie(value, mountBasePath, secure) {
  const path = mountBasePath || "/"
  return `${TUNNEL_COOKIE_NAME}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=2592000${secure ? "; Secure" : ""}`
}

/**
 * @param {string} raw
 * @returns {string}
 */
function escapeHtml(raw) {
  return String(raw || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

/**
 * Renders a self-contained share-key unlock page for browser visitors.
 * @param {{ name: string, description?: string }} mount
 * @param {string} errorMsg
 * @returns {string}
 */
function renderUnlockPage(mount, errorMsg = "") {
  const title = escapeHtml(mount.description || mount.name)
  const slug = escapeHtml(mount.name)
  const errBlock = errorMsg
    ? `<p id="key-error" class="err" role="alert">${escapeHtml(errorMsg)}</p>`
    : ""
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>访问验证 · ${title}</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; min-height: 100dvh; display: grid;
      grid-template-columns: minmax(0, 1fr); place-items: center; padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f5f5f7; color: #18181b;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #09090b; color: #fafafa; }
      .card { background: #18181b !important; border-color: #27272a !important; }
      input { background: #09090b !important; color: #fafafa !important; border-color: #3f3f46 !important; }
      .sub { color: #a1a1aa !important; }
    }
    .card {
      width: 100%; max-width: 380px; background: #fff; border: 1px solid #e4e4e7;
      border-radius: 14px; padding: clamp(16px, 5vw, 24px); overflow-wrap: anywhere;
      box-shadow: 0 8px 30px rgba(0,0,0,.06);
    }
    h1 { margin: 0 0 6px; font-size: 16px; font-weight: 600; }
    .sub { margin: 0 0 18px; font-size: 13px; color: #71717a; line-height: 1.5; }
    .badge {
      display: inline-block; font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 11px; padding: 2px 7px; border-radius: 6px;
      background: rgba(113,113,122,.14); margin-bottom: 10px;
    }
    input {
      width: 100%; height: 38px; padding: 0 12px; border-radius: 8px;
      border: 1px solid #d4d4d8; font-size: 16px; outline: none;
    }
    input:focus { outline: 2px solid #2563eb; outline-offset: 2px; }
    button {
      margin-top: 12px; width: 100%; height: 44px; border: 0; border-radius: 8px;
      background: #18181b; color: #fff; font-size: 14px; font-weight: 500; cursor: pointer;
    }
    .err { margin: 10px 0 0; font-size: 13px; color: #b91c1c; }
    @media (prefers-color-scheme: dark) {
      button { background: #fafafa; color: #09090b; }
      input:focus { outline-color: #60a5fa; }
      .err { color: #fca5a5; }
    }
  </style>
</head>
<body>
  <form class="card" method="post">
    <div class="badge">${slug}</div>
    <h1>${title}</h1>
    <p class="sub">此共享服务受访问密钥保护，请输入密钥后继续访问。</p>
    <input name="_moon_tunnel_key" type="password" aria-label="访问密钥" placeholder="请输入访问密钥"
      ${errorMsg ? 'aria-invalid="true" aria-describedby="key-error"' : ""}
      autofocus required autocomplete="current-password" />
    ${errBlock}
    <button type="submit">验证并进入</button>
  </form>
</body>
</html>`
}

/**
 * @param {string} targetBase
 * @param {string} reqPath
 * @param {boolean} isMcp
 * @returns {string}
 */
function buildTargetUrl(targetBase, reqPath, isMcp) {
  const path = typeof reqPath === "string" && reqPath ? reqPath : "/"
  if (isMcp) {
    if (path === "/") return targetBase
    if (path.startsWith("?")) return `${targetBase}${path}`
    return targetBase.replace(/\/+$/, "") + path
  }
  const target = new URL(targetBase)
  const local = target.pathname.replace(/\/+$/, "")
  const relative =
    local && underPrefix(path, local) ? path.slice(local.length) : path
  const url = new URL(
    target.origin +
      local +
      (relative.startsWith("/") ? relative : "/" + relative)
  )
  if (
    url.origin !== target.origin ||
    (local && !underPrefix(url.pathname, local))
  )
    throw new Error("请求超出挂载路径。")
  return url.href
}

/**
 * Rewrites a local Set-Cookie Path attribute so it stays scoped to mountBasePath.
 * @param {string} cookie
 * @param {string} mountBasePath
 * @param {URL} target
 * @returns {string}
 */
function rewriteSetCookiePath(cookie, mountBasePath, target) {
  if (!mountBasePath) return cookie
  if (/;\s*path\s*=\s*\/([^;\s]*)/i.test(cookie)) {
    return cookie.replace(/;\s*path\s*=\s*(\/[^;\s]*)/i, (_, p) => {
      const path = rewriteRootPath(p, mountBasePath, target)
      return "; Path=" + (path === mountBasePath + "/" ? mountBasePath : path)
    })
  }
  return `${cookie}; Path=${mountBasePath}`
}

/**
 * @param {{
 *   storage: { readJson: Function, updateJson: Function },
 *   secrets: { getGroup: Function, setGroup: Function },
 *   mcpGatewayStatus: () => Promise<{ url: string, running: boolean, enabled: boolean }>,
 *   getContext: () => { enabled: boolean, origin: string, serverId: string },
 *   onStatusChange?: () => void,
 * }} deps
 */
export function createTunnelManager(deps) {
  const file = "tunnels.json"
  let config
  let hostToken = ""
  let tunnelId = ""
  let loading
  const digest = (value) =>
    createHash("sha256").update(value).digest("hex").slice(0, 32)
  function publicUrl(name) {
    const { origin } = deps.getContext()
    return online && !blocked.has(name)
      ? tunnelPublicUrl(origin, tunnelId, name)
      : ""
  }
  let cachedMcp = {
    url: "http://127.0.0.1:19826/mcp",
    running: false,
    enabled: false,
  }
  let ws
  let reconnectTimer
  let reconnectAttempt = 0
  let closed = false
  const blocked = new Set()
  let online = false
  let issue = ""
  /** @typedef {{ relayOrigin:string, uploadToken?:string, size:number, started:boolean, chunks: Buffer[], headers: Record<string, string[]>, method: string, path: string, service: string, abort: AbortController, websocket:boolean, peer?: WebSocket }} RequestEntry */
  /** @type {Map<string,RequestEntry>} */
  const activeRequests = new Map()

  function ensureLoaded() {
    return (loading ??= load().catch((error) => {
      loading = undefined
      throw error
    }))
  }

  async function load() {
    if (!hostToken) {
      const secretGroup = await deps.secrets.getGroup("tunnel-host")
      if (secretGroup?.token && typeof secretGroup.token === "string") {
        hostToken = secretGroup.token
      } else {
        hostToken = randomBytes(32).toString("base64url")
        await deps.secrets.setGroup("tunnel-host", { token: hostToken })
      }
    }
    if (!config) {
      const saved = await deps.storage.readJson(
        file,
        { revision: 0, mcpEnabled: false, mounts: [] },
        "本地服务隧道"
      )
      config = {
        revision: Number.isSafeInteger(saved?.revision) ? saved.revision : 0,
        mcpEnabled: saved?.mcpEnabled === true,
        mounts: Array.isArray(saved?.mounts) ? saved.mounts : [],
      }
    }
    return config
  }

  async function refreshMcpGateway() {
    try {
      const next = await deps.mcpGatewayStatus()
      if (next && typeof next.url === "string" && next.url) {
        cachedMcp = {
          url: next.url,
          running: next.running === true,
          enabled: next.enabled === true,
        }
      }
    } catch {
      cachedMcp = { ...cachedMcp, enabled: false, running: false }
    }
    return cachedMcp
  }

  function enabledMounts() {
    if (!config) return []
    const list = []
    if (config.mcpEnabled) {
      list.push({
        name: "mcp",
        builtIn: true,
        enabled: true,
        targetUrl: cachedMcp.url,
        accessToken: "",
        description: "Moon 入站 MCP 服务（使用 MCP 网关独立凭据鉴权）",
      })
    }
    for (const mount of config.mounts) {
      if (mount.enabled) list.push({ ...mount, builtIn: false })
    }
    return list
  }

  function sendFrame(frame) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(frame))
    return true
  }

  function sendRegistration() {
    const services = enabledMounts().map((m) => m.name)
    sendFrame({ type: "register", services, websocket: true })
  }

  /**
   * @param {string} reqId
   * @param {number} statusCode
   * @param {Record<string, string[]>} headers
   * @param {string} [bodyText]
   */
  function sendImmediate(reqId, statusCode, headers, bodyText = "") {
    sendFrame({ type: "res_start", id: reqId, status: statusCode, headers })
    if (bodyText) {
      sendFrame({
        type: "res_chunk",
        id: reqId,
        data: Buffer.from(bodyText, "utf8").toString("base64"),
      })
    }
    sendFrame({ type: "res_end", id: reqId })
  }

  /**
   * The request stays registered until the upstream socket closes. Revocation,
   * relay disconnect and browser cancellation use the same abort path as HTTP.
   * @param {string} id
   * @param {RequestEntry} entry
   * @param {URL} url
   * @param {Record<string,string>} headers
   * @param {string} base
   * @param {URL} target
   */
  function openWebSocket(id, entry, url, headers, base, target) {
    url.protocol = "ws:"
    const protocols = Object.entries(entry.headers)
      .filter(([name]) => name.toLowerCase() === "sec-websocket-protocol")
      .flatMap(([, values]) => values.flatMap((value) => value.split(",")))
      .map((value) => value.trim())
      .filter(Boolean)
    const peer = new WebSocket(url, protocols, {
      headers,
      followRedirects: false,
      handshakeTimeout: 15000,
      perMessageDeflate: false,
      maxPayload: WS_MESSAGE_LIMIT,
    })
    entry.peer = peer
    return new Promise((resolve) => {
      let opened = false
      let failure = 502
      /** @type {string[]} */
      let cookies = []
      const abort = () => {
        if (peer.readyState !== WebSocket.CLOSING) peer.terminate()
      }
      entry.abort.signal.addEventListener("abort", abort, { once: true })
      peer.on("upgrade", (res) => {
        cookies = (res.headers["set-cookie"] || []).map((cookie) =>
          rewriteSetCookiePath(cookie, base, target)
        )
      })
      peer.on("unexpected-response", (_request, res) => {
        if (res.statusCode >= 400 && res.statusCode <= 599)
          failure = res.statusCode
        res.destroy()
        peer.terminate()
      })
      peer.on("error", () => {
        // ws emits close after error, including failed handshakes.
        if (peer.readyState === WebSocket.OPEN) peer.terminate()
      })
      peer.on("open", () => {
        if (entry.abort.signal.aborted) return peer.terminate()
        opened = true
        sendFrame({
          type: "ws_ready",
          id,
          protocol: peer.protocol,
          headers: { "set-cookie": cookies },
        })
      })
      peer.on("message", (data, binary) => {
        if (entry.abort.signal.aborted || peer.readyState !== WebSocket.OPEN)
          return
        if (!ws || ws.bufferedAmount > WS_QUEUE_LIMIT) {
          peer.close(1013, "tunnel congested")
          return
        }
        const bytes = Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.isBuffer(data)
            ? data
            : Buffer.from(data)
        sendFrame({
          type: "ws_message",
          id,
          binary,
          data: bytes.toString("base64"),
        })
      })
      peer.once("close", (status, reason) => {
        entry.abort.signal.removeEventListener("abort", abort)
        if (!entry.abort.signal.aborted) {
          if (opened)
            sendFrame({
              type: "ws_close",
              id,
              status: status === 1006 ? 1011 : status,
              error: reason.toString(),
            })
          else sendImmediate(id, failure, {})
        }
        resolve(undefined)
      })
    })
  }

  function receiveWebSocket(frame) {
    const peer = activeRequests.get(frame.id)?.peer
    if (!peer || peer.readyState !== WebSocket.OPEN) return
    if (frame.type === "ws_close") {
      const code = frame.status
      const valid =
        (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
        (code >= 3000 && code <= 4999)
      if (
        Number.isInteger(code) &&
        valid &&
        typeof (frame.error ?? "") === "string" &&
        Buffer.byteLength(frame.error ?? "") <= 123
      )
        peer.close(code, frame.error)
      else peer.close()
      return
    }
    if (typeof (frame.data ?? "") !== "string")
      return peer.close(1002, "invalid data")
    const bytes = Buffer.from(frame.data || "", "base64")
    if (bytes.length > WS_MESSAGE_LIMIT) peer.close(1009, "message too large")
    else if (peer.bufferedAmount + bytes.length > WS_QUEUE_LIMIT)
      peer.close(1013, "slow consumer")
    else peer.send(bytes, { binary: frame.binary === true })
  }

  /**
   * @param {string} reqId
   * @param {RequestEntry} entry
   * @param {Response} response
   * @param {Record<string,string[]>} resHeaders
   * @param {ReadableStream<Uint8Array<ArrayBuffer>> | null} body
   * @param {boolean} canTransform
   */
  async function sendResponse(
    reqId,
    entry,
    response,
    resHeaders,
    body,
    canTransform
  ) {
    const contentType = response.headers.get("content-type") || ""
    const length = Number(resHeaders["content-length"]?.[0])
    const events = /^text\/event-stream\b/i.test(contentType)
    const canStream = Boolean(entry.uploadToken)
    const stream = Boolean(
      canStream &&
      body &&
      !events &&
      (!Number.isSafeInteger(length) ||
        length < 0 ||
        length > INLINE_LIMIT ||
        ws?.bufferedAmount > INLINE_QUEUE_LIMIT)
    )
    const compressible =
      /^(?:text\/|application\/(?:javascript|json|xml|wasm)\b|image\/svg\+xml\b)/i.test(
        contentType
      )
    if (
      canStream &&
      body &&
      !events &&
      canTransform &&
      compressible &&
      response.status === 200
    ) {
      const vary = resHeaders.vary || []
      if (
        !vary.some((line) =>
          line
            .split(",")
            .some((name) =>
              ["*", "accept-encoding"].includes(name.trim().toLowerCase())
            )
        )
      )
        resHeaders.vary = [...vary, "Accept-Encoding"]
      if (stream && acceptsGzip(getHeader(entry.headers, "accept-encoding"))) {
        body = body.pipeThrough(new CompressionStream("gzip"), {
          signal: entry.abort.signal,
        })
        resHeaders["content-encoding"] = ["gzip"]
        delete resHeaders["content-length"]
        delete resHeaders["content-md5"]
        delete resHeaders["content-digest"]
        if (resHeaders.etag?.[0]?.startsWith('"'))
          resHeaders.etag = ["W/" + resHeaders.etag[0]]
      }
    }
    if (
      !sendFrame({
        type: "res_start",
        id: reqId,
        status: response.status,
        headers: resHeaders,
        stream,
      })
    ) {
      entry.abort.abort()
      return
    }
    try {
      if (stream && body) {
        const url = new URL(
          "/moon/tunnel/v1/response/" + encodeURIComponent(reqId),
          entry.relayOrigin
        )
        url.searchParams.set("serverId", tunnelId)
        const upload = {
          method: "POST",
          headers: {
            Authorization: "Bearer " + entry.uploadToken,
            "Content-Type": "application/octet-stream",
          },
          redirect: /** @type {const} */ ("error"),
          signal: entry.abort.signal,
          duplex: /** @type {const} */ ("half"),
          body,
        }
        const result = await fetch(url, upload)
        if (result.status !== 204) {
          await result.body?.cancel()
          throw new Error("隧道回传失败")
        }
        // The authenticated upload EOF is the end marker.
        return
      }
      if (body) {
        const reader = body.getReader()
        let size = 0
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.length
            if (canStream && !events && size > INLINE_LIMIT)
              throw new Error("短响应超限")
            for (
              let offset = 0;
              offset < value.length;
              offset += MAX_CHUNK_BYTES
            ) {
              const { signal } = entry.abort
              const deadline = Date.now() + 15000
              while (ws?.bufferedAmount > INLINE_QUEUE_LIMIT) {
                if (Date.now() >= deadline) throw new Error("隧道发送超时")
                await delay(15, undefined, { signal })
              }
              signal.throwIfAborted()
              if (
                !sendFrame({
                  type: "res_chunk",
                  id: reqId,
                  data: Buffer.from(
                    value.subarray(offset, offset + MAX_CHUNK_BYTES)
                  ).toString("base64"),
                })
              )
                throw new Error("隧道已断开")
            }
          }
        } finally {
          reader.releaseLock()
        }
      }
      if (!entry.abort.signal.aborted) sendFrame({ type: "res_end", id: reqId })
    } catch {
      if (entry.abort.signal.aborted) return
      entry.abort.abort()
      sendFrame({ type: "res_end", id: reqId, error: "上游响应中断" })
    }
  }

  async function handleIncomingRequest(reqId) {
    const entry = activeRequests.get(reqId)
    if (!entry) return
    if (entry.abort.signal.aborted) return

    const mount = enabledMounts().find((m) => m.name === entry.service)
    if (
      !mount ||
      (entry.websocket && (mount.builtIn || entry.method !== "GET"))
    ) {
      sendImmediate(
        reqId,
        404,
        { "content-type": ["text/plain; charset=utf-8"] },
        "未挂载该服务"
      )
      return
    }
    if (mount.builtIn) {
      const gateway = await refreshMcpGateway()
      if (entry.abort.signal.aborted) return
      if (!gateway.running || !gateway.enabled)
        return sendImmediate(reqId, 503, {}, "MCP 网关未运行")
      mount.targetUrl = gateway.url
    }

    const relay = new URL(entry.relayOrigin)
    const isHttps = relay.protocol === "https:"
    const mountBasePath = `/moon/t/${tunnelId}/${mount.name}`
    const accept = getHeader(entry.headers, "accept")
    const wantsHtml = !entry.websocket && accept.includes("text/html")
    const methodUpper = entry.method.toUpperCase()
    const bodyBuf =
      entry.chunks.length > 0 ? Buffer.concat(entry.chunks) : Buffer.alloc(0)

    entry.chunks.length = 0

    // Custom mount share-key authentication (Header / Cookie / Unlock Form).
    const { effectivePath, queryKey } = splitMountQuery(
      entry.path || "/",
      mount
    )
    let consumedBearer = false
    if (!mount.builtIn && mount.accessToken) {
      const expectedCookie = signMountCookie(
        hostToken + tunnelId,
        mount.name,
        mount.accessToken
      )
      const cookies = parseCookies(getHeader(entry.headers, "cookie"))
      const cookieVal = cookies.get(TUNNEL_COOKIE_NAME) || ""
      const xToken = getHeader(entry.headers, "x-tunnel-token")
      const authHeader = getHeader(entry.headers, "authorization")
      const bearer = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : ""
      const contentType = getHeader(entry.headers, "content-type").toLowerCase()

      // 1. Handle unlock form submission (POST _moon_tunnel_key=...)
      if (
        methodUpper === "POST" &&
        contentType.includes("application/x-www-form-urlencoded")
      ) {
        const form = new URLSearchParams(bodyBuf.toString("utf8"))
        if (form.has("_moon_tunnel_key")) {
          const submitted = (form.get("_moon_tunnel_key") || "").trim()
          if (safeEqual(submitted, mount.accessToken)) {
            const location = mountBasePath + effectivePath
            sendImmediate(reqId, 303, {
              location: [location],
              "set-cookie": [
                buildTunnelSetCookie(expectedCookie, mountBasePath, isHttps),
              ],
              "cache-control": ["no-store"],
            })
            return
          }
          sendImmediate(
            reqId,
            401,
            {
              "content-type": ["text/html; charset=utf-8"],
              "cache-control": ["no-store"],
            },
            renderUnlockPage(mount, "密钥不正确，请重新输入。")
          )
          return
        }
      }

      if (
        queryKey &&
        safeEqual(queryKey, mount.accessToken) &&
        methodUpper === "GET" &&
        wantsHtml
      ) {
        return sendImmediate(reqId, 302, {
          location: [mountBasePath + effectivePath],
          "set-cookie": [
            buildTunnelSetCookie(expectedCookie, mountBasePath, isHttps),
          ],
          "cache-control": ["no-store"],
        })
      }
      {
        consumedBearer = safeEqual(bearer, mount.accessToken)
        const authorized =
          safeEqual(queryKey || "", mount.accessToken) ||
          safeEqual(cookieVal, expectedCookie) ||
          safeEqual(xToken, mount.accessToken) ||
          consumedBearer
        if (!authorized) {
          if (methodUpper === "GET" && wantsHtml) {
            sendImmediate(
              reqId,
              401,
              {
                "content-type": ["text/html; charset=utf-8"],
                "cache-control": ["no-store"],
              },
              renderUnlockPage(mount)
            )
            return
          }
          sendImmediate(
            reqId,
            401,
            {
              "content-type": ["application/json; charset=utf-8"],
              "www-authenticate": ['Bearer realm="MoonTunnel"'],
            },
            JSON.stringify({
              error: "unauthorized",
              message: "需要提供有效的访问密钥。",
            })
          )
          return
        }
      }
    }

    let targetUrl
    let target
    let parsedTarget
    try {
      const safeBase = validateLoopbackTarget(mount.targetUrl)
      target = new URL(safeBase)
      targetUrl = buildTargetUrl(safeBase, effectivePath, mount.builtIn)
      parsedTarget = new URL(targetUrl)
    } catch (error) {
      sendImmediate(
        reqId,
        502,
        { "content-type": ["text/plain; charset=utf-8"] },
        error instanceof Error ? error.message : String(error)
      )
      return
    }

    /** @type {Record<string, string>} */
    const forwardHeaders = { host: parsedTarget.host }
    for (const [k, vals] of Object.entries(entry.headers || {})) {
      const lower = k.toLowerCase()
      if (
        HOP_BY_HOP_HEADERS.has(lower) ||
        lower.startsWith("x-forwarded-") ||
        lower.startsWith("sec-websocket-") ||
        (mount.builtIn && (lower === "origin" || lower === "referer")) ||
        (consumedBearer && lower === "authorization")
      )
        continue
      if (lower === "cookie") {
        const cleaned = stripTunnelCookie(vals.join("; "))
        if (cleaned) forwardHeaders.cookie = cleaned
        continue
      }
      if (Array.isArray(vals) && vals.length)
        forwardHeaders[lower] = vals.join(", ")
    }
    if (
      mount.builtIn &&
      queryKey &&
      !getHeader(entry.headers, "authorization")
    ) {
      forwardHeaders.authorization = `Bearer ${queryKey}`
    }
    forwardHeaders["accept-encoding"] = "identity"
    if (!mount.builtIn && mountBasePath) {
      // Only map our own public origin. Preserve foreign origins for upstream checks.
      if (forwardHeaders.origin === relay.origin)
        forwardHeaders.origin = target.origin
      if (forwardHeaders.referer) {
        const ref = URL.parse(forwardHeaders.referer)
        if (ref?.origin === relay.origin) {
          if (underPrefix(ref.pathname, mountBasePath)) {
            const path = ref.pathname.slice(mountBasePath.length) || "/"
            forwardHeaders.referer = buildTargetUrl(target.href, path, false)
          } else delete forwardHeaders.referer
        }
      }
      forwardHeaders["x-forwarded-host"] = relay.host
      forwardHeaders["x-forwarded-port"] =
        relay.port || (isHttps ? "443" : "80")
      forwardHeaders["x-forwarded-prefix"] = mountBasePath
      forwardHeaders["x-forwarded-proto"] = isHttps ? "https" : "http"
    }

    if (entry.websocket) {
      return openWebSocket(
        reqId,
        entry,
        parsedTarget,
        forwardHeaders,
        mountBasePath,
        target
      )
    }

    const hasBody = !["GET", "HEAD"].includes(methodUpper) && bodyBuf.length > 0
    try {
      const response = await fetch(targetUrl, {
        method: entry.method,
        headers: forwardHeaders,
        body: hasBody ? bodyBuf : undefined,
        redirect: "manual",
        signal: entry.abort.signal,
      })

      const encoding = response.headers.get("content-encoding")
      // fetch decodes supported encodings but retains the wire headers.
      const decoded =
        response.body &&
        encoding &&
        encoding
          .split(",")
          .every((name) =>
            /^(?:gzip|x-gzip|deflate|x-deflate|br|zstd)$/i.test(name.trim())
          )
      /** @type {Record<string, string[]>} */
      const resHeaders = {}
      response.headers.forEach((value, key) => {
        if (
          decoded &&
          [
            "content-encoding",
            "content-length",
            "content-md5",
            "content-digest",
          ].includes(key)
        )
          return
        if (decoded && key === "etag" && value.startsWith('"'))
          value = "W/" + value
        const lower = key.toLowerCase()
        if (lower === "set-cookie") return
        if (lower === "location" && !mount.builtIn) {
          const redirect = URL.parse(value, parsedTarget)
          if (redirect && redirect.origin === relay.origin) {
            resHeaders[key] = [
              rewriteRootPath(
                redirect.pathname + redirect.search + redirect.hash,
                mountBasePath,
                target
              ),
            ]
          } else {
            resHeaders[key] = [
              redirect
                ? rewriteRootPath(redirect.href, mountBasePath, target)
                : value,
            ]
          }
          return
        }
        if (!resHeaders[key]) resHeaders[key] = []
        resHeaders[key].push(value)
      })
      const setCookies = response.headers.getSetCookie?.() ?? []
      if (setCookies.length) {
        resHeaders["set-cookie"] = mount.builtIn
          ? setCookies
          : setCookies.map((c) =>
              rewriteSetCookiePath(c, mountBasePath, target)
            )
      }

      const contentType = response.headers.get("content-type") || ""
      const isHtml = /\btext\/html\b/i.test(contentType)
      const isCss = /\btext\/css\b/i.test(contentType)
      const contentLengthHeader = Number(
        response.headers.get("content-length") || "0"
      )
      const canTransform =
        methodUpper !== "HEAD" &&
        response.status !== 206 &&
        !response.headers.has("content-range") &&
        (!encoding || decoded || encoding.toLowerCase() === "identity") &&
        !/\bno-transform\b/i.test(forwardHeaders["cache-control"] || "") &&
        !/\bno-transform\b/i.test(response.headers.get("cache-control") || "")
      const shouldRewrite =
        canTransform &&
        !mount.builtIn &&
        Boolean(mountBasePath) &&
        response.status >= 200 &&
        response.status < 300 &&
        !/charset\s*=\s*["']?(?!utf-?8\b|us-ascii\b)[a-z0-9_-]+/i.test(
          contentType
        ) &&
        Boolean(response.body) &&
        (isHtml || isCss) &&
        (!Number.isFinite(contentLengthHeader) ||
          contentLengthHeader <= MAX_REWRITE_BYTES)

      let body = response.body
      if (shouldRewrite && body) {
        const rewrite = isHtml ? rewriteHtmlText : rewriteCssText
        body = await rewriteDocument(
          body,
          resHeaders,
          (text) => rewrite(text, mountBasePath, target),
          entry.abort.signal
        )
      }
      if (entry.abort.signal.aborted) return

      await sendResponse(reqId, entry, response, resHeaders, body, canTransform)
    } catch {
      if (entry.abort.signal.aborted) return
      entry.abort.abort()
      sendImmediate(
        reqId,
        502,
        { "content-type": ["text/plain; charset=utf-8"] },
        "无法连接本地服务。"
      )
    }
  }

  function disconnectSocket(reason = "隧道已停止") {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
    }
    for (const entry of activeRequests.values()) entry.abort.abort()
    activeRequests.clear()
    const current = ws
    ws = undefined
    blocked.clear()
    online = false
    if (current) {
      current.removeAllListeners()
      current.on("error", () => {})
      if (
        current.readyState === WebSocket.OPEN ||
        current.readyState === WebSocket.CONNECTING
      ) {
        current.close(1000, reason)
      }
    }
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer) return
    const ctx = deps.getContext()
    if (
      !ctx.enabled ||
      !ctx.origin ||
      !ctx.serverId ||
      enabledMounts().length === 0
    )
      return
    const delay =
      RECONNECT_DELAYS_MS[
        Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)
      ]
    reconnectAttempt++
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      void syncConnection()
    }, delay)
  }

  async function syncConnection() {
    if (closed) return
    await ensureLoaded()
    const ctx = deps.getContext()
    const active = enabledMounts()
    if (!ctx.enabled || !ctx.origin || !ctx.serverId || active.length === 0) {
      issue = active.length === 0 ? "未启用任何本地挂载服务" : "远程访问未启用"
      disconnectSocket()
      deps.onStatusChange?.()
      return
    }

    if (closed) return
    const credential = createHmac("sha256", hostToken)
      .update(JSON.stringify([ctx.origin, ctx.serverId]))
      .digest("hex")
    const nextId = digest(credential)
    if (nextId !== tunnelId) disconnectSocket("identity changed")
    tunnelId = nextId
    if (ws && ws.readyState === WebSocket.OPEN) {
      sendRegistration()
      return
    }
    if (ws && ws.readyState === WebSocket.CONNECTING) return

    disconnectSocket("reconnecting")
    const url = tunnelConnectUrl(ctx.origin, tunnelId)
    issue = "正在连接服务隧道…"
    const socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${credential}` },
    })
    ws = socket

    socket.on("open", () => {
      if (ws !== socket || closed) return
      reconnectAttempt = 0
      issue = "等待中继确认挂载…"
      sendRegistration()
      deps.onStatusChange?.()
    })

    socket.on("message", (raw) => {
      if (ws !== socket || closed) return
      let frame
      try {
        frame = JSON.parse(raw.toString("utf8"))
      } catch {
        return
      }
      switch (frame.type) {
        case "registered":
          blocked.clear()
          if (Array.isArray(frame.blocked)) {
            for (const name of frame.blocked) blocked.add(name)
          }
          online = true
          issue = ""
          deps.onStatusChange?.()
          break
        case "ping":
          sendFrame({ type: "pong", nonce: frame.nonce })
          break
        case "req_start": {
          if (activeRequests.has(frame.id)) break
          activeRequests.set(frame.id, {
            relayOrigin: ctx.origin,
            uploadToken:
              typeof frame.uploadToken === "string"
                ? frame.uploadToken.trim()
                : undefined,
            websocket: frame.websocket === true,
            size: 0,
            started: false,
            chunks: [],
            headers: frame.headers || {},
            method: frame.method || "GET",
            path: frame.path || "/",
            service: frame.service || "",
            abort: new AbortController(),
          })
          break
        }
        case "req_chunk": {
          const entry = activeRequests.get(frame.id)
          if (entry && !entry.started && frame.data) {
            const chunk = Buffer.from(frame.data, "base64")
            entry.size += chunk.length
            if (entry.size > 32 * 1024 * 1024) {
              activeRequests.delete(frame.id)
              sendImmediate(frame.id, 413, {}, "请求体过大")
              break
            }
            entry.chunks.push(chunk)
          }
          break
        }
        case "req_end": {
          const current = activeRequests.get(frame.id)
          if (!current || current.started) break
          current.started = true
          void handleIncomingRequest(frame.id)
            .catch(() => {
              if (!current.abort.signal.aborted)
                sendImmediate(frame.id, 502, {}, "转发失败")
            })
            .finally(() => {
              if (activeRequests.get(frame.id) === current)
                activeRequests.delete(frame.id)
            })
          break
        }
        case "ws_message":
        case "ws_close":
          receiveWebSocket(frame)
          break
        case "abort": {
          const entry = activeRequests.get(frame.id)
          if (entry) {
            entry.abort.abort()
            activeRequests.delete(frame.id)
          }
          break
        }
      }
    })

    socket.on("close", (code, reason) => {
      if (ws !== socket) return
      disconnectSocket()
      const text = reason?.toString("utf8") || ""
      issue = text ? `隧道已断开（${code}: ${text}）` : `隧道已断开（${code}）`
      deps.onStatusChange?.()
      scheduleReconnect()
    })

    socket.on("error", (err) => {
      if (ws !== socket) return
      issue = `隧道连接异常：${err.message}`
    })
  }

  async function saveConfig(expectedRevision, updater) {
    await ensureLoaded()
    if (expectedRevision !== config.revision) {
      throw new Error("本地挂载配置已变化，请刷新后重试。")
    }
    const next = updater(config)
    await deps.storage.updateJson(file, config, expectedRevision, () => next)
    const previous = new Map(enabledMounts().map((m) => [m.name, m]))
    config = next
    const current = new Map(enabledMounts().map((m) => [m.name, m]))
    // Revoking access also terminates already authorized requests.
    for (const [id, entry] of activeRequests) {
      const before = previous.get(entry.service)
      const after = current.get(entry.service)
      if (
        !after ||
        before?.accessToken !== after.accessToken ||
        before?.targetUrl !== after.targetUrl
      ) {
        entry.abort.abort()
        activeRequests.delete(id)
        sendFrame({ type: "res_end", id, error: "挂载已关闭" })
      }
    }
    await syncConnection()
    return status()
  }

  async function status() {
    await ensureLoaded()
    const mcpState = await refreshMcpGateway()
    const mcpUrl = publicUrl("mcp")
    return {
      revision: config.revision,
      online,
      issue,
      mcp: {
        name: "mcp",
        enabled: config.mcpEnabled,
        blocked: config.mcpEnabled && blocked.has("mcp"),
        targetUrl: mcpState.url,
        publicUrl: mcpUrl,
        gatewayRunning: mcpState.running,
      },
      mounts: config.mounts.map((m) => {
        const pub = publicUrl(m.name)
        const token = typeof m.accessToken === "string" ? m.accessToken : ""
        return {
          name: m.name,
          targetUrl: m.targetUrl,
          enabled: m.enabled === true,
          blocked: m.enabled === true && blocked.has(m.name),
          accessToken: token,
          hasAccessToken: Boolean(token),
          description: m.description || "",
          publicUrl: pub,
          shareUrl:
            pub && token
              ? `${pub}?__moon_key=${encodeURIComponent(token)}`
              : pub,
        }
      }),
    }
  }

  return {
    sync: syncConnection,
    disconnect: disconnectSocket,
    status,
    async configureMcp({ enabled, revision }) {
      return saveConfig(revision, (current) => ({
        ...current,
        mcpEnabled: Boolean(enabled),
        revision: current.revision + 1,
      }))
    },
    async saveMount({
      name,
      targetUrl,
      enabled,
      accessToken,
      description,
      revision,
    }) {
      const cleanName =
        typeof name === "string" ? name.trim().toLowerCase() : ""
      if (!SERVICE_NAME_RE.test(cleanName) || cleanName === "mcp") {
        throw new Error(
          "服务标识须为 1–32 位小写字母、数字或短横线，且不能使用保留名称 mcp。"
        )
      }
      const cleanTarget = validateLoopbackTarget(targetUrl)
      const cleanDesc =
        typeof description === "string" ? description.trim().slice(0, 120) : ""
      const cleanToken =
        typeof accessToken === "string" ? accessToken.trim() : ""
      return saveConfig(revision, (current) => {
        const idx = current.mounts.findIndex((m) => m.name === cleanName)
        const prev = idx >= 0 ? current.mounts[idx] : undefined
        const nextMount = {
          name: cleanName,
          targetUrl: cleanTarget,
          enabled: enabled !== false,
          accessToken:
            accessToken === undefined ? prev?.accessToken || "" : cleanToken,
          description: cleanDesc,
        }
        const mounts =
          idx >= 0
            ? current.mounts.map((m, i) => (i === idx ? nextMount : m))
            : [...current.mounts, nextMount]
        return {
          ...current,
          mounts,
          revision: current.revision + 1,
        }
      })
    },
    async removeMount({ name, revision }) {
      return saveConfig(revision, (current) => {
        const mounts = current.mounts.filter((m) => m.name !== name)
        if (mounts.length === current.mounts.length) {
          throw new Error("未找到对应的本地挂载服务。")
        }
        return {
          ...current,
          mounts,
          revision: current.revision + 1,
        }
      })
    },
    close() {
      closed = true
      disconnectSocket("service closed")
    },
  }
}

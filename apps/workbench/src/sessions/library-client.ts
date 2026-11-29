export function localUrl(path: string, params?: URLSearchParams) {
  const expected = new URLSearchParams(window.location.search).get(
    "workbenchPid"
  )
  const url = new URL(path, window.location.origin)
  if (params) url.search = params.toString()
  if (expected !== null) url.searchParams.set("workbenchPid", expected)
  return url.pathname + url.search
}

export async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store" })
  const body = await response.json()
  if (!response.ok)
    throw new Error(body.error || `读取失败（${response.status}）`)
  return body
}

export function displayTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(+date)
    ? date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "时间未知"
}

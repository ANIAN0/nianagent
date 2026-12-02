const digits =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

type SourceMap = { version: number; sources: string[]; mappings: string }
type OriginalPosition = {
  column: number
  source: string
  line: number
  originalColumn: number
}

export function inlinePluginSourceMap(code: string, url: string) {
  const inline =
    /^\/\/[#@] sourceMappingURL=data:application\/json(?:;charset=[^;\s]+)?;base64,([A-Za-z0-9+/=]+)\s*$/m.exec(
      code
    )
  if (!inline) return undefined
  try {
    const map = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(inline[1]), (char) => char.charCodeAt(0))
      )
    ) as SourceMap
    if (
      map.version !== 3 ||
      !Array.isArray(map.sources) ||
      typeof map.mappings !== "string"
    )
      return undefined
    let sourceIndex = 0
    let originalLine = 0
    let originalColumn = 0
    const rows = map.mappings.split(";").map((row) => {
      let column = 0
      const positions: OriginalPosition[] = []
      for (const segment of row.split(",")) {
        const fields: number[] = []
        let value = 0
        let shift = 0
        for (const char of segment) {
          const digit = digits.indexOf(char)
          if (digit < 0 || shift > 30) throw new Error("SourceMap 格式无效。")
          value += (digit & 31) * 2 ** shift
          if (digit & 32) shift += 5
          else {
            fields.push((value & 1 ? -1 : 1) * Math.floor(value / 2))
            value = shift = 0
          }
        }
        if (!fields.length) continue
        column += fields[0]
        if (fields.length >= 4) {
          sourceIndex += fields[1]
          originalLine += fields[2]
          originalColumn += fields[3]
          positions.push({
            column,
            source: map.sources[sourceIndex],
            line: originalLine + 1,
            originalColumn: originalColumn + 1,
          })
        } else
          positions.push({ column, source: "", line: 0, originalColumn: 0 })
      }
      return positions
    })
    const location = new RegExp(
      `${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:(\\d+):(\\d+)`,
      "g"
    )
    return (stack: string) =>
      stack.replace(location, (frame, line, column) => {
        const position = rows[Number(line) - 1]?.findLast(
          (entry) => entry.column < Number(column)
        )
        return position?.source
          ? `${position.source}:${position.line}:${position.originalColumn}`
          : frame
      })
  } catch {
    return undefined
  }
}

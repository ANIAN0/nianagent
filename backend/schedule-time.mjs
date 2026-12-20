import { Temporal } from "@js-temporal/polyfill"
import { operationError } from "./operation-issue.mjs"

const minuteMs = 60_000
const dayMs = 86_400_000
const lastInstant = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
const calendarCycle = 146_097

function invalid(summary, field) {
  return operationError("schedule_invalid_timing", summary, "none", field)
}

function zone(value) {
  try {
    if (!/^[A-Za-z_][A-Za-z0-9_+/-]*$/.test(value)) throw new Error()
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions()
      .timeZone
  } catch {
    throw invalid(
      "请输入有效的 IANA 时区，例如 Asia/Shanghai。",
      "timing.timeZone"
    )
  }
}

function resolveMinute(date, minute, timeZone) {
  const local = date.toPlainDateTime({
    hour: Math.floor(minute / 60),
    minute: minute % 60,
  })
  const earlier = local.toZonedDateTime(timeZone, { disambiguation: "earlier" })
  return earlier.toPlainDateTime().equals(local)
    ? earlier.epochMilliseconds
    : null
}

function minuteOfDay(time) {
  const [hour, minute] = time.split(":").map(Number)
  return hour * 60 + minute
}

// Calendar matching follows DSH's five numeric Cron fields and day matching.
function cronField(field, min, max, sunday = false) {
  const values = new Set()
  for (const item of field.split(",")) {
    const match = /^(\*|([0-9]+)(?:-([0-9]+))?)(?:\/([0-9]+))?$/.exec(item)
    if (!match || (match[4] && match[2] && !match[3]))
      throw invalid(
        "Cron 只接受数字、范围、列表及星号或范围步长。",
        "timing.expression"
      )
    const [, base, rangeStart, rangeEnd, stride] = match
    const first = base === "*" ? min : Number(rangeStart)
    const last = base === "*" ? max : Number(rangeEnd ?? rangeStart)
    const step = stride ? Number(stride) : 1
    if (
      first < min ||
      last > max ||
      first > last ||
      !Number.isSafeInteger(step) ||
      step < 1
    )
      throw invalid("Cron 字段超出允许范围。", "timing.expression")
    for (let value = first; value <= last; value += step)
      values.add(sunday && value === 7 ? 0 : value)
  }
  return values
}

function cron(expression) {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5)
    throw invalid(
      "Cron 需要五个字段，依次填写分、时、日、月、星期。",
      "timing.expression"
    )
  const [minute, hour, day, month, weekday] = fields
  const minutes = cronField(minute, 0, 59)
  const hours = cronField(hour, 0, 23)
  const days = cronField(day, 1, 31)
  const months = cronField(month, 1, 12)
  const weekdays = cronField(weekday, 0, 7, true)
  const restrictedDays = !day.startsWith("*") && !weekday.startsWith("*")
  const times = [...hours].flatMap((value) =>
    [...minutes].map((part) => value * 60 + part)
  )
  times.sort((a, b) => a - b)
  return {
    times,
    matches(date) {
      if (!months.has(date.getUTCMonth() + 1)) return false
      const dayMatches = days.has(date.getUTCDate())
      const weekdayMatches = weekdays.has(date.getUTCDay())
      return restrictedDays
        ? dayMatches || weekdayMatches
        : dayMatches && weekdayMatches
    },
  }
}

function calendar(timing, timeZone, boundary, direction, floor = -Infinity) {
  const local =
    Temporal.Instant.fromEpochMilliseconds(boundary).toZonedDateTimeISO(
      timeZone
    )
  const day = new Date(0)
  day.setUTCFullYear(local.year, local.month - 1, local.day)
  const { times, matches } =
    timing.kind === "cron"
      ? cron(timing.expression)
      : {
          times: [minuteOfDay(timing.time)],
          matches: (date) =>
            timing.kind === "daily" ||
            timing.weekdays.includes(date.getUTCDay() || 7),
        }
  const candidates = direction === 1 ? times : [...times].reverse()
  for (
    let index = 0;
    index <= calendarCycle;
    index++, day.setTime(day.getTime() + direction * dayMs)
  ) {
    const year = day.getUTCFullYear()
    if (
      year < 1 ||
      year > 9999 ||
      (direction === -1 && day.getTime() < floor - 2 * dayMs)
    )
      break
    if (!matches(day)) continue
    const date = new Temporal.PlainDate(
      year,
      day.getUTCMonth() + 1,
      day.getUTCDate()
    )
    for (const minute of candidates) {
      // For the current local date, a smaller local time cannot be in the
      // future when the earlier occurrence is the authoritative one.
      if (
        index === 0 &&
        direction === 1 &&
        minute <= local.hour * 60 + local.minute
      )
        continue
      const at = resolveMinute(date, minute, timeZone)
      if (at === null || at > lastInstant) continue
      if (direction === 1 ? at > boundary : at <= boundary && at >= floor)
        return at
    }
  }
  return null
}

export function scheduleNext(rule, after) {
  const { timing, anchor, targetAt } = rule
  if (timing.kind === "at") return targetAt > after ? targetAt : null
  if (timing.kind === "every") {
    const interval = timing.minutes * minuteMs
    const next =
      anchor +
      Math.max(1, Math.floor((after - anchor) / interval) + 1) * interval
    return next <= lastInstant ? next : null
  }
  return calendar(timing, timing.timeZone, after, 1)
}

export function scheduleOccurrence(rule, due, now) {
  const { timing, anchor } = rule
  if (timing.kind === "at") return { at: due, next: null }
  if (timing.kind === "every") {
    const interval = timing.minutes * minuteMs
    const at = anchor + Math.floor((now - anchor) / interval) * interval
    return { at: Math.max(at, due), next: scheduleNext(rule, now) }
  }
  const following = scheduleNext(rule, due)
  if (following === null || following > now) return { at: due, next: following }
  return {
    at: calendar(timing, timing.timeZone, now, -1, due) ?? due,
    next: scheduleNext(rule, now),
  }
}

export function normalizeScheduleTiming(input) {
  if (input.kind === "manual") return { kind: "manual" }
  const timing = { ...input }
  if (timing.kind !== "every") timing.timeZone = zone(timing.timeZone)
  if (timing.kind === "weekly") {
    if (
      timing.weekdays.length === 0 ||
      timing.weekdays.some((day) => day < 1 || day > 7)
    )
      throw invalid("请选择至少一个有效的星期。", "timing.weekdays")
    timing.weekdays = [...new Set(timing.weekdays)].sort((a, b) => a - b)
  }
  if (timing.kind === "cron") {
    timing.expression = timing.expression.trim().replace(/\s+/g, " ")
    cron(timing.expression)
  }
  if (
    timing.kind === "every" &&
    !Number.isSafeInteger(timing.minutes * minuteMs)
  )
    throw invalid("固定间隔过长，请缩短间隔。", "timing.minutes")
  return timing
}

export function prepareScheduleTiming(input, now, previous) {
  const timing = normalizeScheduleTiming(input)
  if (timing.kind === "manual") return { timing }
  if (
    previous &&
    Object.keys(timing).every(
      (key) =>
        JSON.stringify(timing[key]) === JSON.stringify(previous.timing[key])
    )
  )
    return previous

  const rule = { timing }
  if (timing.kind === "every") rule.anchor = now
  if (timing.kind === "at") {
    let date
    try {
      date = Temporal.PlainDate.from(timing.date)
    } catch {
      throw invalid("请选择有效的日期。", "timing.date")
    }
    if (date.year < 1) throw invalid("请选择有效的日期。", "timing.date")
    rule.targetAt = resolveMinute(
      date,
      minuteOfDay(timing.time),
      timing.timeZone
    )
    if (
      rule.targetAt === null ||
      rule.targetAt <= now ||
      rule.targetAt > lastInstant
    )
      throw invalid("请选择未来且实际存在的本地时间。", "timing.time")
  }
  if (scheduleNext(rule, now) === null)
    throw invalid("该规则没有可安排的未来时间。", "timing")
  return rule
}

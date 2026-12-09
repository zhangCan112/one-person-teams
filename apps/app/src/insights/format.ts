/**
 * 数值、词元与时间的显示格式。纯函数，无状态。
 */

/** 1234567 -> "1.23M"；最多两位小数，去掉尾随零。 */
export function compact(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1e9) return trim(n / 1e9) + "B"
  if (abs >= 1e6) return trim(n / 1e6) + "M"
  if (abs >= 1e3) return trim(n / 1e3) + "K"

  return String(Math.round(n))
}

function trim(n: number): string {
  const fixed = n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)

  return fixed.replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1")
}

/** 美元金额；小额保留更多精度。 */
export function money(usd: number): string {
  if (!Number.isFinite(usd)) return "$0"
  if (Math.abs(usd) >= 100) return `$${usd.toFixed(0)}`
  if (Math.abs(usd) >= 1) return `$${usd.toFixed(2)}`

  return `$${usd.toFixed(3)}`
}

/** 占比写成 "12.3%"；整体为空时为 null。 */
export function ratio(part: number, whole: number): string | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null

  return `${((part / whole) * 100).toFixed(1)}%`
}

/** 毫秒 → "340ms"/"1.2s"/"2m05s"。 */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`

  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)

  return `${m}m${String(s).padStart(2, "0")}s`
}

/** 本地日历日，"YYYY-MM-DD"。 */
export function dayKey(ms: number): string {
  const d = new Date(ms)
  const month = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")

  return `${d.getFullYear()}-${month}-${day}`
}

/** "2026-12-09" -> "12-09"。 */
export function dayShort(key: string): string {
  return key.slice(5)
}

/** "12-09 14:03"。 */
export function stamp(ms: number): string {
  const d = new Date(ms)
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`

  return `${dayKey(ms).slice(5)} ${time}`
}

/** 本地化的相对时间；超过一个月回落到日期。 */
export function relative(ms: number, locale: string, now = Date.now()): string {
  const diff = ms - now
  const abs = Math.abs(diff)
  const minute = 60_000
  const hour = 3_600_000
  const day = 86_400_000

  if (abs >= 30 * day) return dayKey(ms)

  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  if (abs < minute) return rtf.format(Math.round(diff / 1000), "second")
  if (abs < hour) return rtf.format(Math.round(diff / minute), "minute")
  if (abs < day) return rtf.format(Math.round(diff / hour), "hour")

  return rtf.format(Math.round(diff / day), "day")
}

/** 表里的几个数的写法。没有的数统一显示 "—"。 */
export function createTrajectoryFormatter(locale: string) {
  const number = new Intl.NumberFormat(locale)
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 })
  const usd = new Intl.NumberFormat(locale, { style: "currency", currency: "USD" })
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "numeric", second: "numeric" })
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" })

  return {
    /** 12.3s、1m 04s；不到 1 秒给毫秒。 */
    duration(ms: number | undefined): string {
      if (ms === undefined) return "—"
      if (ms < 1_000) return `${ms}ms`
      if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
      const minutes = Math.floor(ms / 60_000)
      return `${minutes}m ${String(Math.floor((ms % 60_000) / 1_000)).padStart(2, "0")}s`
    },
    tokens(value: number | undefined): string {
      return value === undefined ? "—" : compact.format(value)
    },
    tokensExact(value: number | undefined): string {
      return value === undefined ? "—" : number.format(value)
    },
    /** 1.2 KB、3.4 MB；给媒体大小这类不用词元数的数。 */
    bytes(value: number | undefined): string {
      if (value === undefined) return "—"
      if (value < 1024) return `${number.format(value)} B`
      const units = ["KB", "MB", "GB", "TB"] as const
      let size = value / 1024
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024
        unit++
      }
      return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`
    },
    /** 小额给四位小数：一步的成本常常不到一分钱，两位小数全是 0。 */
    cost(value: number | undefined): string {
      if (value === undefined) return "—"
      return value < 1 && value > 0 ? `$${value.toFixed(4)}` : usd.format(value)
    },
    time(value: number | undefined): string {
      return value === undefined ? "—" : time.format(value)
    },
    /** 只到分钟的时刻，给会话节奏带的起止时间用。 */
    clock(value: number | undefined): string {
      return value === undefined ? "—" : clock.format(value)
    },
    /** 0 到 1 之间的比例，给一位小数的百分数。 */
    rate(value: number | undefined): string {
      return value === undefined ? "—" : `${(value * 100).toFixed(1)}%`
    },
    /** 每秒多少个词元。 */
    perSecond(value: number | undefined): string {
      return value === undefined ? "—" : `${value.toFixed(1)}/s`
    },
  }
}

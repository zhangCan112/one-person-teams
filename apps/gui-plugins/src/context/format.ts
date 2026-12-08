export function createSessionContextFormatter(locale: string) {
  // The fields luxon's DATETIME_MED preset passed to Intl; output is identical.
  const dateTime = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  })
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 })
  const formatNumber = (value: number | null | undefined) =>
    value === undefined || value === null ? "—" : value.toLocaleString(locale)

  return {
    number: formatNumber,
    percent(value: number | null | undefined) {
      return value === undefined || value === null ? "—" : formatNumber(value) + "%"
    },
    time(value: number | undefined) {
      if (!value) return "—"

      return dateTime.format(value)
    },
    /** 12.3k、1.2m；给表里放得下的词元数。 */
    tokens(value: number | undefined): string {
      return value === undefined ? "—" : compact.format(value)
    },
    tokensExact: formatNumber,
    /** 1.2 KB、3.4 MB；给媒体大小这类不用词元数的数。 */
    bytes(value: number | undefined): string {
      if (value === undefined) return "—"
      if (value < 1024) return `${formatNumber(value)} B`
      const units = ["KB", "MB", "GB", "TB"] as const
      let size = value / 1024
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024
        unit++
      }
      return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`
    },
    /** 0 到 1 之间的比例，给一位小数的百分数。 */
    rate(value: number | undefined): string {
      return value === undefined ? "—" : `${(value * 100).toFixed(1)}%`
    },
  }
}

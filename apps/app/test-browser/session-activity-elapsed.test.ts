import { describe, expect, mock, test } from "bun:test"
import { dict } from "@opt-harness/ui/i18n/en"
import type { SessionActivityItem } from "@/session/composer/activity-chips"

const t = (key: keyof typeof dict, params: Record<string, string>) =>
  dict[key].replace(/{{(\w+)}}/g, (_, name: string) => params[name])

const etaT = (key: string, params: Record<string, string>) =>
  key === "session.activity.job.eta" ? `${params.duration} left` : t(key as keyof typeof dict, params)

mock.module("@/runtime/i18n/language", () => ({
  useLanguage: () => ({ t, activitySummary: () => "work" }),
}))

const { formatElapsed, formatEta, progressPercent, progressRatio, reuseActivityItems, safePreviewUrls } = await import(
  "@/session/composer/activity-chips"
)

describe("formatElapsed", () => {
  test.each([
    [0, "0s"],
    [12_400, "12s"],
    [59_999, "59s"],
    [60_000, "1m 00s"],
    [65_000, "1m 05s"],
    [3_599_000, "59m 59s"],
    [3_720_000, "1h 02m"],
    [-5_000, "0s"],
  ])("%p ms reads %p", (ms, expected) => expect(formatElapsed(ms, t)).toBe(expected))
})

describe("job progress", () => {
  test.each([
    [{ progress: 0, total: 10 }, 0, 0],
    [{ progress: 3, total: 4 }, 0.75, 75],
    [{ progress: 2, total: 3 }, 2 / 3, 67],
    [{ progress: 10, total: 10 }, 1, 100],
    [{ progress: 12, total: 10 }, 1, 100],
    [{ progress: -2, total: 10 }, 0, 0],
    [{ progress: 5 }, undefined, undefined],
    [{ progress: 5, total: 0 }, undefined, undefined],
    [{ progress: 5, total: -1 }, undefined, undefined],
    [{ progress: Number.NaN, total: 10 }, undefined, undefined],
    [{ progress: 5, total: Number.POSITIVE_INFINITY }, undefined, undefined],
    [undefined, undefined, undefined],
  ])("%p has ratio %p and percent %p", (input, ratio, percent) => {
    expect(progressRatio(input)).toBe(ratio)
    expect(progressPercent(input)).toBe(percent)
  })

  test.each([
    [12, "12s left"],
    [0.4, "1s left"],
    [12.2, "13s left"],
    [60, "1m 00s left"],
    [3_720, "1h 02m left"],
    [0, undefined],
    [-5, undefined],
    [Number.NaN, undefined],
    [Number.POSITIVE_INFINITY, undefined],
    [undefined, undefined],
  ])("%p eta seconds reads %p", (seconds, expected) => expect(formatEta(seconds, etaT)).toBe(expected))

  test("keeps only inline raster previews and caps the list", () => {
    const png = "data:image/png;base64,AAAA"
    const jpeg = "data:image/jpeg;base64,BBBB"
    const webp = "data:image/webp;base64,CCCC"

    expect(
      safePreviewUrls([
        "https://example.com/preview.png",
        "javascript:alert(1)",
        "data:image/svg+xml;base64,DDDD",
        png,
        jpeg,
        webp,
        "blob:http://localhost/preview",
      ]),
    ).toEqual([png, jpeg, webp])
    expect(safePreviewUrls(undefined)).toEqual([])
  })
})

describe("reuseActivityItems", () => {
  const subagent = (key: string, label: string, jobs?: readonly string[]) => {
    const base = {
      type: "subagent" as const,
      key,
      target: key,
      sessionID: key,
      agent: "general",
      label,
      started: 1_000,
    }

    if (!jobs) return base

    return { ...base, jobs }
  }

  test("returns the same array and item references when every row matches", () => {
    const first = [subagent("ses_1", "Alpha", ["job_1"]), subagent("ses_2", "Beta")]
    const next = [subagent("ses_1", "Alpha", ["job_1"]), subagent("ses_2", "Beta")]

    const merged = reuseActivityItems(first, next)
    expect(merged).toBe(first)
    expect(merged[0]).toBe(first[0])
    expect(merged[1]).toBe(first[1])
  })

  test("reuses unchanged rows while replacing only modified ones", () => {
    const first = [subagent("ses_1", "Alpha"), subagent("ses_2", "Beta")]
    const next = [subagent("ses_1", "Alpha"), subagent("ses_2", "Beta updated")]

    const merged = reuseActivityItems(first, next)
    expect(merged).not.toBe(first)
    expect(merged[0]).toBe(first[0])
    expect(merged[1]).toBe(next[1])
  })

  test("reuses rows whose progress is unchanged and replaces one when progress moves", () => {
    const progress = {
      progress: 1,
      total: 4,
      phase: "Rendering",
      message: "Frame 2",
      etaSeconds: 12,
      previews: ["data:image/png;base64,AAAA"],
    }
    const row = (key: string, value?: SessionActivityItem["progress"]): SessionActivityItem => ({
      ...subagent(key, key),
      progress: value,
    })
    const first = [row("ses_1", { ...progress }), row("ses_2", { ...progress })]
    const same = [row("ses_1", { ...progress, previews: [...progress.previews] }), row("ses_2", { ...progress })]

    const kept = reuseActivityItems(first, same)
    expect(kept).toBe(first)

    const moved = [row("ses_1", { ...progress, progress: 2 }), row("ses_2", { ...progress })]
    const updated = reuseActivityItems(first, moved)
    expect(updated).not.toBe(first)
    expect(updated[0]).toBe(moved[0])
    expect(updated[1]).toBe(first[1])
  })

  test("replaces a shell row when its persistent flag changes", () => {
    const shellItem = (persistent?: boolean): SessionActivityItem => ({
      key: "sh_1",
      type: "shell",
      label: "serve",
      target: "sh_1",
      started: 1,
      persistent,
    })
    const first = [shellItem()]
    const next = [shellItem(true)]

    const merged = reuseActivityItems(first, next)
    expect(merged).not.toBe(first)
    expect(merged[0]).toBe(next[0])
  })
})

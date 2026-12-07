import { describe, expect, test } from "bun:test"
import { DEFAULT_WAKE_PROMPT, normalizeConfig } from "./config"

describe("normalizeConfig", () => {
  test("不写选项也有可用的默认值", () => {
    expect(normalizeConfig(undefined)).toEqual({ wakeBufferMs: 120_000, fastFail: false, wakePrompt: DEFAULT_WAKE_PROMPT })
  })

  test("非法值退回默认值，超范围的值收到范围内", () => {
    const config = normalizeConfig({ wakeBufferSeconds: "abc", fastFail: "yes", wakePrompt: "  " })
    expect(config.wakeBufferMs).toBe(120_000)
    expect(config.fastFail).toBe(false)
    expect(config.wakePrompt).toBe(DEFAULT_WAKE_PROMPT)
    expect(normalizeConfig({ wakeBufferSeconds: -5 }).wakeBufferMs).toBe(0)
    expect(normalizeConfig({ wakeBufferSeconds: "90" }).wakeBufferMs).toBe(90_000)
  })
})

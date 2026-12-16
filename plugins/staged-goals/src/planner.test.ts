import { describe, expect, test } from "bun:test"
import { MAX_OBJECTIVE, MAX_STAGES } from "./stages"
import { planPrompt, readPlan } from "./planner"

describe("readPlan", () => {
  test("读一个干净的 JSON 数组", () => {
    expect(readPlan('[{"objective":"Build the list"},{"objective":"Build the cart"}]')).toEqual({
      objectives: ["Build the list", "Build the cart"],
    })
  })

  test("代码围栏、前后说明和纯字符串项都容忍，目标裁掉首尾空白", () => {
    const reply = 'Here you go:\n```json\n[ " Build the list ", {"objective":"  Build the cart  "} ]\n```\nHope it helps.'

    expect(readPlan(reply)).toEqual({ objectives: ["Build the list", "Build the cart"] })
  })

  test("没有数组、数组没写完、JSON 坏了、一项都没有，都说清楚", () => {
    expect(readPlan("I cannot help with that.")).toEqual({ problem: "the reply has no JSON array" })
    expect(readPlan("[{oops")).toEqual({ problem: "the reply has no JSON array" })
    expect(readPlan("[{oops]")).toEqual({ problem: expect.stringMatching(/^the JSON array could not be parsed/) })
    expect(readPlan('{"objective":"x"}')).toEqual({ problem: "the reply has no JSON array" })
    expect(readPlan("[]")).toEqual({ problem: "the reply lists no stages" })
  })

  test("阶段没有目标、目标太长、阶段太多，都不收", () => {
    expect(readPlan('[{"objective":"ok"},{}]')).toEqual({ problem: "stage 2 has no objective" })
    expect(readPlan('[{"objective":"ok"},"   "]')).toEqual({ problem: "stage 2 has no objective" })
    expect(readPlan(`[{"objective":"${"x".repeat(MAX_OBJECTIVE + 1)}"}]`)).toEqual({
      problem: `stage 1 is longer than ${MAX_OBJECTIVE} characters`,
    })

    const many = Array.from({ length: MAX_STAGES + 1 }, () => '{"objective":"x"}').join(",")

    expect(readPlan(`[${many}]`)).toEqual({ problem: `the reply lists ${MAX_STAGES + 1} stages, more than ${MAX_STAGES}` })
  })
})

describe("planPrompt", () => {
  test("带上总目标，要求只回 JSON 数组", () => {
    const prompt = planPrompt("Build a shop", false)

    expect(prompt.endsWith("Overall objective:\nBuild a shop")).toBe(true)
    expect(prompt).toContain("Do not call any tools")
    expect(prompt).not.toContain("could not be read")
  })

  test("重试时提醒上一条回复读不出来", () => {
    expect(planPrompt("Build a shop", true)).toContain("Your previous reply could not be read as that array.")
  })

  test("只交代活动与机制边界，不写死阶段数量、字数或阶段写法", () => {
    const prompt = planPrompt("Build a shop", false)

    expect(prompt).toContain("main requirement")
    expect(prompt).toContain("conversation context")
    expect(prompt).toContain("only the current stage's objective")
    expect(prompt).toContain("do not put stage numbers")
    expect(prompt).toContain("numbered series")
    expect(prompt).toContain("do not describe later stages")
    expect(prompt).not.toContain("2 to 8")
    expect(prompt).not.toContain("300 words")
    expect(prompt).not.toContain("self-contained")
    expect(prompt).not.toContain("checkable conditions")
  })
})

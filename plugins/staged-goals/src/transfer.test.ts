import { describe, expect, test } from "bun:test"
import { MAX_OBJECTIVE, MAX_OVERALL, MAX_STAGES } from "./stages"
import {
  MAX_BRIEF,
  briefMessage,
  createTransferDraft,
  createTransferQueue,
  readDispatchTarget,
  readDraftInput,
  sessionTitleFor,
  validateDispatchTarget,
} from "./transfer"

const valid = {
  objective: " 完成商店改造 ",
  brief: " ## 背景\n旧方案 ",
  stages: [{ objective: " 阶段 0：理解上下文 " }, { objective: "阶段 1：实现" }],
}

describe("readDraftInput", () => {
  test("收窄模型参数并裁掉首尾空白", () => {
    expect(readDraftInput(valid)).toEqual({
      objective: "完成商店改造",
      brief: "## 背景\n旧方案",
      stages: ["阶段 0：理解上下文", "阶段 1：实现"],
    })
  })

  test("阶段也接受字符串项（防御性）", () => {
    expect(readDraftInput({ ...valid, stages: [" 阶段 0 ", "阶段 1"] })).toMatchObject({
      stages: ["阶段 0", "阶段 1"],
    })
  })

  test("对象、目标、简报、阶段不合法时给出问题", () => {
    expect(readDraftInput(null)).toEqual({ problem: "pass an object with objective, brief and stages" })
    expect(readDraftInput({ ...valid, objective: "  " })).toEqual({ problem: "the objective is empty" })
    expect(readDraftInput({ ...valid, objective: "x".repeat(MAX_OVERALL + 1) })).toEqual({
      problem: `the objective is longer than ${MAX_OVERALL} characters`,
    })
    expect(readDraftInput({ ...valid, brief: " " })).toEqual({ problem: "the brief is empty" })
    expect(readDraftInput({ ...valid, brief: "x".repeat(MAX_BRIEF + 1) })).toEqual({
      problem: `the brief is longer than ${MAX_BRIEF} characters`,
    })
    expect(readDraftInput({ ...valid, stages: "x" })).toEqual({ problem: "stages must be an array" })
    expect(readDraftInput({ ...valid, stages: [] })).toEqual({ problem: "stages must list at least stage 0" })
    expect(readDraftInput({ ...valid, stages: Array.from({ length: MAX_STAGES + 1 }, () => valid.stages[0]) })).toEqual({
      problem: `the plan holds at most ${MAX_STAGES} stages`,
    })
    expect(readDraftInput({ ...valid, stages: [{ objective: " " }] })).toEqual({
      problem: "stage 0 has no usable objective",
    })
    expect(readDraftInput({ ...valid, stages: [{ objective: "x".repeat(MAX_OBJECTIVE + 1) }] })).toEqual({
      problem: `stage 0 is longer than ${MAX_OBJECTIVE} characters`,
    })
  })
})

describe("交接计划草稿与执行队列", () => {
  test("草稿给阶段编号，没有派发记录", () => {
    expect(
      createTransferDraft({
        sessionID: "ses_1",
        directory: "/repo",
        objective: "Build the shop",
        brief: "Brief",
        stages: ["Stage 0", "Stage 1"],
        now: 100,
      }),
    ).toEqual({
      sessionID: "ses_1",
      directory: "/repo",
      objective: "Build the shop",
      brief: "Brief",
      stages: [
        { id: "s1", objective: "Stage 0" },
        { id: "s2", objective: "Stage 1" },
      ],
      createdAt: 100,
      updatedAt: 100,
    })
  })

  test("派发队列把第一个阶段设为当前阶段，保留草稿的阶段 id", () => {
    const draft = createTransferDraft({
      sessionID: "ses_1",
      directory: "/repo",
      objective: "Build the shop",
      brief: "Brief",
      stages: ["Stage 0", "Stage 1"],
      now: 100,
    })
    const queue = createTransferQueue({
      sessionID: "ses_2",
      directory: "/repo",
      objective: draft.objective,
      stages: draft.stages,
      planID: "p1",
      now: 200,
    })

    expect(queue).toMatchObject({
      sessionID: "ses_2",
      directory: "/repo",
      objective: "Build the shop",
      status: "running",
      planID: "p1",
      createdAt: 200,
      updatedAt: 200,
      stages: [
        { id: "s1", objective: "Stage 0", status: "active", startedAt: 200 },
        { id: "s2", objective: "Stage 1", status: "pending" },
      ],
    })
  })

  test("开场消息带共享背景标题，会话标题压缩空白并截断", () => {
    expect(briefMessage("## 背景\n内容")).toContain("Shared handoff brief")
    expect(briefMessage("## 背景\n内容")).toContain("## 背景\n内容")
    expect(sessionTitleFor("  一个\n  很长  的目标  ")).toBe("一个 很长 的目标")
    expect(sessionTitleFor("x".repeat(100))).toBe(`${"x".repeat(79)}…`)
  })
})

describe("派发目标校验", () => {
  const options = {
    agents: [{ id: "build", name: "build" }],
    models: [{ id: "m1", providerID: "p1", name: "Model 1", variants: ["fast"] }],
  }

  test("解析模式与模型，缺字段时说明问题", () => {
    expect(readDispatchTarget({ agent: " build ", model: { id: "m1", providerID: "p1", variant: "fast" } })).toEqual({
      agent: "build",
      model: { id: "m1", providerID: "p1", variant: "fast" },
    })
    expect(readDispatchTarget({ agent: "build", model: { id: "m1", providerID: "p1" } })).toEqual({
      agent: "build",
      model: { id: "m1", providerID: "p1" },
    })
    expect(readDispatchTarget({ agent: "", model: { id: "m1", providerID: "p1" } })).toEqual({
      problem: "the target agent is required",
    })
    expect(readDispatchTarget({ agent: "build" })).toEqual({ problem: "the target model is required" })
    expect(readDispatchTarget({ agent: "build", model: { id: "" } })).toEqual({
      problem: "the target model needs providerID and id",
    })
  })

  test("校验目标模式、模型和变体是否可用", () => {
    const target = readDispatchTarget({ agent: "build", model: { id: "m1", providerID: "p1", variant: "fast" } })
    if ("problem" in target) throw new Error("expected a target")

    expect(validateDispatchTarget(options, target)).toBeUndefined()
    expect(validateDispatchTarget(options, { ...target, agent: "plan" })).toContain("not available")
    expect(validateDispatchTarget(options, { ...target, model: { ...target.model, variant: "slow" } })).toContain(
      'no variant "slow"',
    )
    expect(validateDispatchTarget(options, { ...target, model: { id: "m2", providerID: "p1" } })).toContain(
      "not available",
    )
  })
})

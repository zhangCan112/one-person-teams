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
  stages: [{ objective: " 理解上下文并核对事实 " }, { objective: "实现改动并验证" }],
  confirmAfterOpening: true,
}

describe("readDraftInput", () => {
  test("收窄模型参数并裁掉首尾空白", () => {
    expect(readDraftInput(valid)).toEqual({
      objective: "完成商店改造",
      brief: "## 背景\n旧方案",
      stages: ["理解上下文并核对事实", "实现改动并验证"],
      confirmAfterOpening: true,
    })
  })

  test("阶段也接受字符串项（防御性）", () => {
    expect(readDraftInput({ ...valid, stages: [" 理解上下文 ", "实现改动"] })).toMatchObject({
      stages: ["理解上下文", "实现改动"],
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
    expect(readDraftInput({ ...valid, stages: [] })).toEqual({ problem: "stages must list at least one stage" })
    expect(readDraftInput({ ...valid, stages: Array.from({ length: MAX_STAGES + 1 }, () => valid.stages[0]) })).toEqual({
      problem: `the plan holds at most ${MAX_STAGES} stages`,
    })
    expect(readDraftInput({ ...valid, stages: [{ objective: " " }] })).toEqual({
      problem: "stage 1 has no usable objective",
    })
    expect(readDraftInput({ ...valid, stages: [{ objective: "x".repeat(MAX_OBJECTIVE + 1) }] })).toEqual({
      problem: `stage 1 is longer than ${MAX_OBJECTIVE} characters`,
    })
    expect(readDraftInput({ ...valid, confirmAfterOpening: undefined })).toEqual({
      problem: "pass confirmAfterOpening as true or false",
    })
    expect(readDraftInput({ ...valid, confirmAfterOpening: "yes" })).toEqual({
      problem: "pass confirmAfterOpening as true or false",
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
        confirmAfterOpening: true,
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
      confirmAfterOpening: true,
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
      confirmAfterOpening: true,
      now: 100,
    })
    const queue = createTransferQueue({
      sessionID: "ses_2",
      directory: "/repo",
      objective: draft.objective,
      stages: draft.stages,
      confirmAfterOpening: draft.confirmAfterOpening,
      planID: "p1",
      now: 200,
    })

    expect(queue).toMatchObject({
      sessionID: "ses_2",
      directory: "/repo",
      objective: "Build the shop",
      status: "running",
      confirmAfterOpening: true,
      planID: "p1",
      createdAt: 200,
      updatedAt: 200,
      stages: [
        { id: "s1", objective: "Stage 0", status: "active", startedAt: 200 },
        { id: "s2", objective: "Stage 1", status: "pending" },
      ],
    })
  })

  test("不需要阶段 0 确认时队列不设确认标记", () => {
    const queue = createTransferQueue({
      sessionID: "ses_2",
      directory: "/repo",
      objective: "Build the shop",
      stages: [{ id: "s1", objective: "Stage 0" }],
      confirmAfterOpening: false,
      planID: "p1",
      now: 200,
    })

    expect(queue.confirmAfterOpening).toBeUndefined()
  })

  test("开场消息只带共享背景，不提示后面还有阶段", () => {
    const message = briefMessage("## 背景\n内容")

    expect(message).toContain("Shared handoff brief")
    expect(message).toContain("## 背景\n内容")
    expect(message).not.toContain("for every stage")
    expect(message).not.toMatch(/\bstages?\b/i)
  })

  test("会话标题压缩空白并截断", () => {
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

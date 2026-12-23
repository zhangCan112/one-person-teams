import { Plugin } from "@opencode/plugin"
import { createPinpointFormInput, waitForForm } from "./forms"
import {
  formatCancelled,
  formatInvalid,
  formatInvalidFeedback,
  formatSubmitted,
  formatUnavailable,
  parseFeedback,
  parseReviewInput,
  PINPOINT_DESCRIPTION,
  PINPOINT_INPUT,
  PINPOINT_SHORT_DESCRIPTION,
  validateFeedbackTargets,
  type PinpointReview,
} from "./review"

/**
 * pinpoint-tool：让模型把方案或长文本按要点交给用户逐点评审。
 *
 * 一次工具调用 = 一份不可变评审快照：校验输入后，用官方公开的 session.form 请求把快照挂到会话上，
 * 内置界面插件 apps/gui-plugins/src/pinpoint 负责显示面板、收集批注，并通过 session.form.reply 把
 * JSON 反馈写回。工具等 form.replied / form.cancelled 或调用停止，最后把可读摘要返回给模型。
 * 不存插件状态，不注册 RPC；表单随工具调用结束而消失。只在顶层会话里可用，子会话和自动化调用被拒绝。
 */
export default Plugin.define({
  id: "pinpoint-tool",
  async setup(ctx) {
    const registration = await ctx.tool.transform((tools) => {
      // 只保留 Pinpoint 作为提问/评审入口；禁用本插件（-pinpoint-tool）会恢复官方 Question。
      tools.remove("question")
      tools.namespace({ name: "pinpoint", description: PINPOINT_SHORT_DESCRIPTION })
      tools.add({
        name: "pinpoint",
        // 走默认 Code Mode：目录只显示命名空间短描述，完整描述与 schema 由 search 按需取回。
        // permission 保留原来的动作名 pinpoint，已有模式与会话权限规则不受命名空间影响。
        options: { namespace: "pinpoint", permission: "pinpoint" },
        description: PINPOINT_DESCRIPTION,
        input: PINPOINT_INPUT,
        execute: async (input, context) => {
          const parsed = parseReviewInput(input)
          if (!parsed.ok) return formatInvalid(parsed.error)
          const review: PinpointReview = parsed.review

          if (context.automation) return formatUnavailable(review, "no user can review an automated call")

          const sessionID = context.sessionID
          const signal = context.signal

          try {
            const session = await ctx.session.get({ sessionID }, { signal })
            if (session.parentID) return formatUnavailable(review, "only top-level sessions can request a review")
          } catch (error) {
            return formatUnavailable(review, `the session could not be read (${describe(error)})`)
          }
          if (signal.aborted) return formatCancelled(review, "aborted")

          let formID: string
          try {
            const form = await ctx.session.form.create(createPinpointFormInput(sessionID, review), { signal })
            formID = form.id
          } catch (error) {
            return formatUnavailable(review, `the review form could not be created (${describe(error)})`)
          }

          const outcome = await waitForForm({
            sessionID,
            formID,
            signal,
            io: {
              get: (signal) => ctx.session.form.get({ sessionID, formID }, { signal }),
              cancel: async (message) => {
                await ctx.session.form.cancel({ sessionID, formID, message })
              },
              events: (streamSignal) =>
                ctx.event.subscribe({
                  types: ["form.replied", "form.cancelled"],
                  signal: streamSignal,
                }),
            },
          })

          if (outcome.type === "aborted") return formatCancelled(review, "aborted")
          if (outcome.type === "cancelled") return formatCancelled(review, "user")

          const feedback = parseFeedback(outcome.answer)
          if (!feedback.ok) return formatInvalidFeedback(review, feedback.error)
          const targets = validateFeedbackTargets(review, feedback.feedback)
          if (!targets.ok) return formatInvalidFeedback(review, targets.error)
          return formatSubmitted(review, feedback.feedback)
        },
      })
    })

    return () => registration.dispose()
  },
})

function describe(error: unknown): string {
  if (typeof error === "string") return error.slice(0, 300)
  const message = typeof error === "object" && error !== null && "message" in error ? error.message : undefined
  return typeof message === "string" && message !== "" ? message.slice(0, 300) : "unknown error"
}

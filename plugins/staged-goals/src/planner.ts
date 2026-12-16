// 侧通道：一次瞬时的 `session.generate`，把总目标拆成按顺序的阶段。这里只有提示词和读回复的规则，
// 调用由 index.ts 发起。
//
// 隔离是这个设计的要点：规划器的回复不进会话记录，主会话每次只拿到当前一个阶段的目标。阶段目标依托
// 当前会话已经聊通的上下文，不提前描述后面的阶段——模型知道了后面要做什么，就容易跳过眼前这一步。

import { MAX_OBJECTIVE, MAX_STAGES, readObjective } from "./stages"

/** 给规划器的说明。它带着会话的上下文回答，所以知道用户之前谈了什么。 */
const INSTRUCTIONS = [
  "You are planning staged goals for this coding session. Below is the user's overall objective; it is the main requirement. Use it together with the conversation context to plan ordered stage goals the session works on one at a time.",
  "This session already has the context from the conversation. Let the objective and the conversation decide how many stages are useful and what each stage covers.",
  "",
  "As the session works through the plan, only the current stage's objective is handed to /goal, one at a time, and later stages stay out of the conversation. So for each stage:",
  "- keep it focused on that stage; do not describe later stages or the work that belongs to them;",
  "- write it as the goal for that stage, not as part of a numbered series: do not put stage numbers, ordinals, or labels such as '阶段一', '阶段 1', 'Stage 1', or '第一步' in the objective, and do not mention other stages, previous or next steps, or prerequisites tied to a numbered stage;",
  "- write it in the user's language.",
  "",
  "Do not call any tools. Reply with only a JSON array, without a code fence or any commentary:",
  '[{"objective": "..."}, {"objective": "..."}]',
].join("\n")

/** 规划器收到的提示词。`retry` 时附一句：上一条回复读不出来。 */
export function planPrompt(objective: string, retry: boolean): string {
  const reminder = retry
    ? "Your previous reply could not be read as that array. Reply again with only the JSON array.\n\n"
    : ""

  return `${INSTRUCTIONS}\n\n${reminder}Overall objective:\n${objective}`
}

export type Plan = { readonly objectives: readonly string[] } | { readonly problem: string }

/**
 * 读规划器的回复：一串阶段目标，或者读不出来的原因。宽容地找 JSON 数组（模型爱加代码围栏和前后说明），
 * 严格地要每一个目标都可用——阶段目标是要原样交给 `/goal` 的。
 */
export function readPlan(text: string): Plan {
  const start = text.indexOf("[")
  const end = text.lastIndexOf("]")

  if (start === -1 || end < start) return { problem: "the reply has no JSON array" }

  let parsed: unknown

  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch (error) {
    return { problem: `the JSON array could not be parsed (${describe(error)})` }
  }

  if (!Array.isArray(parsed)) return { problem: "the reply is not a JSON array" }

  const objectives: string[] = []

  for (const item of parsed) {
    const value = typeof item === "string" ? item : field(item, "objective")
    const objective = readObjective(value)

    if (!objective) {
      return {
        problem:
          typeof value === "string" && value.trim().length > MAX_OBJECTIVE
            ? `stage ${objectives.length + 1} is longer than ${MAX_OBJECTIVE} characters`
            : `stage ${objectives.length + 1} has no objective`,
      }
    }

    objectives.push(objective)
  }

  if (objectives.length === 0) return { problem: "the reply lists no stages" }
  if (objectives.length > MAX_STAGES) return { problem: `the reply lists ${objectives.length} stages, more than ${MAX_STAGES}` }

  return { objectives }
}

/** `value.field`，仅当 `value` 是对象且该字段存在。 */
function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// skill-trail 纯逻辑层直测（node --test）：TUI 侧栏视图从会话记录取数（collectFromTranscript 双形态
// + mention 消费 + 跨形态去重）、展示格式（memberLabel / formatTrailLine）、触发情境摘录
// （extractTriggerContext）。服务端的采集与存储在 track.test.ts / store.test.ts。
import { test } from "node:test"
import assert from "node:assert/strict"
import { collectFromTranscript, extractTriggerContext, formatTrailLine, memberLabel, PROMPT_SNIPPET_MAX, type SkillRecord } from "./trail.ts"

const T0 = new Date(2026, 0, 1, 10, 30, 0).getTime() // 当天 10:30（formatTrailLine 用本地时区）
const ts = (offsetMs: number) => T0 + offsetMs

// ---------- collectFromTranscript ----------

function skillMessage(skillID: string, at: number, name?: string) {
  return { type: "skill", skill: skillID, name, text: "…", time: { created: at } }
}

function userMention(skillID: string, at: number) {
  return { type: "user", time: { created: at }, parts: [{ type: "text", text: `@${skillID}`, skills: [{ id: skillID, mention: true }] }] }
}

function toolPartMessage(skillID: string, at: number, opts?: { agent?: string; status?: string; name?: string }) {
  return {
    type: "assistant",
    agent: opts?.agent,
    time: { created: at },
    parts: [
      {
        type: "tool",
        name: "skill",
        state: { input: { id: skillID }, metadata: { name: opts?.name }, status: opts?.status },
        time: { created: at },
      },
    ],
  }
}

test("collectFromTranscript 专型消息 → 记录；激活前 @mention → user（一次性消费）", () => {
  const messages = [
    userMention("review", ts(0)),
    skillMessage("review", ts(1_000), "Review"),
    skillMessage("review", ts(60_000), "Review"), // 第二次激活无新 mention
  ]
  const out = collectFromTranscript(messages)
  assert.equal(out.length, 2)
  assert.equal(out[0]!.trigger, "user") // mention 命中并被消费
  assert.equal(out[1]!.trigger, "model") // mention 已耗尽
})

test("collectFromTranscript mention 晚于激活不回溯命中", () => {
  const messages = [skillMessage("review", ts(0)), userMention("review", ts(1_000))]
  assert.equal(collectFromTranscript(messages)[0]!.trigger, "model")
})

test("collectFromTranscript 工具部件路径（state.input.id / metadata.name / status / agent）", () => {
  const out = collectFromTranscript([toolPartMessage("review", ts(0), { agent: "build", status: "error", name: "Review" })])
  assert.deepEqual(out, [
    { ts: ts(0), skillID: "review", name: "Review", agent: "build", trigger: "model", status: "error" },
  ])
})

test("collectFromTranscript 双路径同 id 15s 窗口内去重（专型优先，保其 name）", () => {
  const messages = [
    skillMessage("review", ts(0), "Review"),
    toolPartMessage("review", ts(10_000), { name: "Review" }),
    toolPartMessage("review", ts(30_000)), // 窗口外，保留
  ]
  assert.equal(collectFromTranscript(messages).length, 2)
})

test("collectFromTranscript 容忍 content 数组形态 + 按 ts 排序输出", () => {
  const viaContent = {
    type: "assistant",
    time: { created: ts(10_000) },
    content: [
      { type: "tool", name: "skill", state: { input: { id: "b" }, metadata: {}, status: "completed" }, time: { created: ts(10_000) } },
    ],
  }
  const out = collectFromTranscript([viaContent, skillMessage("a", ts(0))])
  assert.deepEqual(out.map((r) => r.skillID), ["a", "b"])
})

test("collectFromTranscript 回填触发情境（激活前最近用户消息，每条记录独立摘录）", () => {
  const messages = [
    { type: "user", time: { created: ts(0) }, text: "帮我看看这个插件是做什么的" },
    skillMessage("review", ts(1_000), "Review"),
    { type: "user", time: { created: ts(60_000) }, text: "再帮我 review 一遍侧栏" },
    toolPartMessage("review", ts(61_000), { name: "Review" }),
  ]
  const out = collectFromTranscript(messages)
  assert.equal(out.length, 2)
  assert.equal(out[0]!.prompt, "帮我看看这个插件是做什么的")
  assert.equal(out[1]!.prompt, "再帮我 review 一遍侧栏")
})

// ---------- 2.2.5 真实形态回归锁（2026-11-03 opencode.db session_message 实证取证） ----------
// 当天 transcript 实测：tool part = {type:"tool", id:"call_…", name:"skill", executed:false,
// state:{input:{id}, status}}——callID 在 part 级 id；工具名在 name 键（非旧 tool 键）；
// metadata 可缺席；消息级 content 数组 + agent 字段。锁死 collectFromTranscript 兼容面
// （宿主升级后此节先红：形状又变了，别等用户报「又失效」）。

test("2.2.5 真实形态：content 数组 + part 级 callID/name 键/executed 冗余键，全链照采", () => {
  const messages = [
    {
      type: "assistant",
      agent: "luna-reviewer",
      time: { created: ts(0) },
      content: [
        { type: "text", text: "调 skill 审查" },
        { type: "tool", id: "call_f7d1", name: "skill", executed: false, state: { input: { id: "code-review" }, status: "completed" }, time: { created: ts(0) } },
      ],
    },
  ]
  assert.deepEqual(collectFromTranscript(messages), [
    { ts: ts(0), skillID: "code-review", name: undefined, agent: "luna-reviewer", trigger: "model", status: "completed" },
  ])
})

// ---------- 2.2.5 真实形态回归锁 II：内联 mention（2026-11-03 本会话二次取证） ----------
// 当天二次实测：用户 @mention 不再产生 type:"skill" 专型消息，而是内联进用户消息——
// 顶层 skills[] 数组带 {id,name,text,mention:{start,end,text}}；且 session.skill.activated
// 对该流程不发射（host 二进制实证：该事件的持久化投影=追加专型消息，而实测 transcript 0 条）。
// 故 mention 必须自身成账，否则用户手动调用从轨迹里消失（仅剩模型工具路）。

function inlineMentionMessage(skillID: string, at: number, text = `@${skillID} `) {
  return {
    type: "user",
    time: { created: at },
    text,
    files: [],
    agents: [],
    skills: [{
      id: skillID,
      name: skillID,
      text: "<skill_content>…",
      mention: { start: 0, end: skillID.length + 1, text: `@${skillID}` },
    }],
  }
}

test("2.2.5 内联 mention（无专型消息）→ 自身成 user 记录，带 name 与情境摘录", () => {
  const messages = [
    inlineMentionMessage("use-pinpoint", ts(0)),
    toolPartMessage("pinpoint", ts(36_000), { name: "pinpoint" }), // 另一 skill 的模型调用，互不干扰
  ]
  const out = collectFromTranscript(messages)
  const mentionRecords = out.filter((r) => r.skillID === "use-pinpoint")
  assert.equal(mentionRecords.length, 1)
  assert.equal(mentionRecords[0]!.trigger, "user")
  assert.equal(mentionRecords[0]!.name, "use-pinpoint")
  assert.equal(mentionRecords[0]!.prompt, "@use-pinpoint")
})

test("2.2.5 mention 后同 id 工具调用 → 单条 user 记录（消费不双计，状态保留）", () => {
  const messages = [
    inlineMentionMessage("pinpoint", ts(0)),
    toolPartMessage("pinpoint", ts(36_000), { status: "completed" }),
  ]
  const out = collectFromTranscript(messages)
  assert.equal(out.length, 1)
  assert.equal(out[0]!.trigger, "user")
  assert.equal(out[0]!.status, "completed")
})

test("2.2.5 工具调用先于 mention → 两次独立激活（model + user 各一条）", () => {
  const messages = [
    toolPartMessage("review", ts(0), { status: "completed" }),
    inlineMentionMessage("review", ts(60_000)),
  ]
  const out = collectFromTranscript(messages)
  assert.equal(out.length, 2)
  assert.equal(out[0]!.trigger, "model")
  assert.equal(out[1]!.trigger, "user")
})

test("双路径去重窗口边界：15s 内（14_999）去重、15s 外（15_001）独立记录", () => {
  const inWindow = [skillMessage("review", ts(0), "Review"), toolPartMessage("review", ts(14_999), { name: "Review" })]
  assert.equal(collectFromTranscript(inWindow).length, 1)
  const outOfWindow = [skillMessage("review", ts(0), "Review"), toolPartMessage("review", ts(15_001), { name: "Review" })]
  assert.equal(collectFromTranscript(outOfWindow).length, 2)
})

// ---------- mention 回合边界（transcript 视图不得回溯变化） ----------
// 无界消费的病：1 月 mention 被跨回合的 3 月工具调用回溯消费 → transcript 视图事后
// 变化（mention 行消失、user 记录搬家到 3 月）。收窄为回合内消费（mention 与激活之间
// 无新用户消息），跨回合各自成账、视图单调。

test("mention 跨回合不被后续工具调用消费 → 各自成账（user 兜底 + model）", () => {
  const messages = [
    inlineMentionMessage("pinpoint", ts(0)),
    { type: "user", time: { created: ts(60_000) }, text: "下一轮请求" },
    toolPartMessage("pinpoint", ts(120_000), { status: "completed" }),
  ]
  const out = collectFromTranscript(messages)
  assert.equal(out.length, 2)
  assert.equal(out[0]!.trigger, "user") // 上回合 mention 自身成账
  assert.equal(out[0]!.ts, ts(0))
  assert.equal(out[1]!.trigger, "model") // 本回合工具调用独立
  assert.equal(out[1]!.ts, ts(120_000))
})

test("mention 同回合长间隔照常消费（36s，回归锁既有语义）", () => {
  const messages = [
    inlineMentionMessage("pinpoint", ts(0)),
    toolPartMessage("pinpoint", ts(36_000), { status: "completed" }),
  ]
  const out = collectFromTranscript(messages)
  assert.equal(out.length, 1)
  assert.equal(out[0]!.trigger, "user")
  assert.equal(out[0]!.status, "completed")
})

// ---------- memberLabel ----------

test("memberLabel agent+title 消歧 / 归属形态多层防御 / 兜底短 id", () => {
  assert.equal(memberLabel({ agentID: "build", title: "重构登录页" }, "ses_1"), "build (重构登录页)")
  assert.equal(memberLabel({ agent: { id: "build" } }, "ses_1"), "build")
  assert.equal(memberLabel({ agent: "build" }, "ses_1"), "build")
  assert.equal(memberLabel({ agentID: "build", title: "build" }, "ses_1"), "build") // 同名不加后缀
  assert.equal(memberLabel({ title: "review" }, "ses_1"), "review")
  assert.equal(memberLabel({}, "ses_abcdefgh"), "…cdefgh") // 尾 6 位兜底
})

test("memberLabel title 截断至 24 字符", () => {
  const long = "一".repeat(30)
  assert.equal(memberLabel({ agentID: "build", title: long }, "ses_1"), `build (${"一".repeat(24)})`)
})

// ---------- formatTrailLine ----------

test("formatTrailLine 本地 HH:MM + 触发徽标 + 错误标记 + skillID 兜底", () => {
  const base = (over: Partial<SkillRecord>): SkillRecord => ({ ts: T0, skillID: "review", trigger: "unknown", ...over })
  assert.equal(formatTrailLine(base({ trigger: "user", name: "Review" })), "10:30 Review (you)")
  assert.equal(formatTrailLine(base({ trigger: "model", name: "Review", status: "error" })), "10:30 Review (auto) ✗")
  assert.equal(formatTrailLine(base({ trigger: "model" })), "10:30 review (auto)") // 无 name 用 skillID
})

test("formatTrailLine 触发情境单行追加（←前缀，16 字符截断）", () => {
  const base = (over: Partial<SkillRecord>): SkillRecord => ({ ts: T0, skillID: "review", trigger: "model", ...over })
  assert.equal(formatTrailLine(base({ name: "Review", prompt: "帮我审查登录页" })), "10:30 Review (auto) ←帮我审查登录页")
  const long = "长".repeat(30)
  assert.equal(formatTrailLine(base({ name: "Review", prompt: long })), `10:30 Review (auto) ←${"长".repeat(16)}…`)
})

// ---------- extractTriggerContext（触发情境摘录） ----------

test("extractTriggerContext 取 ts 前最近一条用户消息，压平空白", () => {
  const messages = [
    { type: "user", time: { created: ts(0) }, parts: [{ type: "text", text: "较早的\n  请求" }] },
    { type: "assistant", time: { created: ts(1_000) }, parts: [{ type: "text", text: "模型回复" }] },
    { type: "user", time: { created: ts(2_000) }, parts: [{ type: "text", text: "@review 帮我审查" }] },
    { type: "user", time: { created: ts(60_000) }, parts: [{ type: "text", text: "晚于激活，不取" }] },
  ]
  assert.equal(extractTriggerContext(messages, ts(3_000)), "@review 帮我审查")
})

test("extractTriggerContext 用户消息文本在顶层 m.text 的形态也认；synthetic 不算用户消息（实证 v2.2.5）", () => {
  const messages = [
    { type: "user", time: { created: ts(0) }, text: "为什么目前为止触发还是0", files: [], agents: [] },
    { type: "assistant", time: { created: ts(1_000) }, content: [{ type: "reasoning" }, { type: "tool" }] },
    { type: "synthetic", time: { created: ts(1_500) }, text: "skill-trail 报告已生成：…" },
    { type: "user", time: { created: ts(60_000) }, text: "晚于激活，不取" },
  ]
  assert.equal(extractTriggerContext(messages, ts(2_000)), "为什么目前为止触发还是0")
})

test("extractTriggerContext 超长截尾加省略号；无用户消息返回 undefined", () => {
  const long = "长".repeat(200)
  const messages = [{ type: "user", time: { created: ts(0) }, parts: [{ type: "text", text: long }] }]
  const out = extractTriggerContext(messages, ts(1_000))!
  assert.equal(out.length, PROMPT_SNIPPET_MAX + 1) // 120 字符 + "…"
  assert.ok(out.endsWith("…"))
  assert.equal(extractTriggerContext([{ type: "assistant", time: { created: ts(0) }, parts: [] }], ts(1_000)), undefined)
  assert.equal(extractTriggerContext([], ts(1_000)), undefined)
})

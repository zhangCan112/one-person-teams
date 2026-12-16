// 两个 RPC 契约，都用 JSON Schema 写（官方 RPC 的原生格式，零依赖）：官方 goal 插件的（只读，外加它的
// `changed` 事件，写法同 goal-tool），和本插件自己的——界面那一半靠它读队列、下指令。两半共用这一个文件，
// 所以它不引入任何 Node 或浏览器才有的东西。
//
// 应答里的队列和结果只描述传输上要检查的字段；两端按 stages.ts 的类型读写（存储里就是这个形状）。
import { Rpc } from "@opencode/plugin/rpc"

const text = { type: "string" } as const

const sessionInput = { type: "object", properties: { sessionID: text }, required: ["sessionID"] } as const

const queue = {
  type: "object",
  properties: {
    sessionID: text,
    directory: text,
    objective: text,
    status: text,
    error: { type: "object" },
    planID: text,
    stages: { type: "array", items: { type: "object" } },
  },
  required: ["sessionID", "objective", "status", "stages"],
} as const

const draft = {
  type: "object",
  properties: {
    sessionID: text,
    directory: text,
    objective: text,
    brief: text,
    stages: { type: "array", items: { type: "object" } },
    dispatched: { type: "object" },
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
  },
  required: ["sessionID", "objective", "brief", "stages"],
} as const

const snapshot = {
  type: "object",
  properties: {
    queue: { anyOf: [queue, { type: "null" }] },
    draft: { anyOf: [draft, { type: "null" }] },
  },
  required: ["queue", "draft"],
} as const

/** 每个队列动作的回答：`ok` 为 true 时带上最新的队列（清除之后是 null），否则 `code` 说明为什么没做。 */
const answer = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    code: text,
    detail: text,
    queue: { anyOf: [queue, { type: "null" }] },
  },
  required: ["ok"],
} as const

/** 交接计划动作的回答：`ok` 为 true 时带上最新的草稿，派发成功时另带新会话 id。 */
const draftAnswer = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    code: text,
    detail: text,
    draft: { anyOf: [draft, { type: "null" }] },
    targetSessionID: text,
  },
  required: ["ok"],
} as const

const draftOptions = {
  type: "object",
  properties: {
    agents: { type: "array", items: { type: "object" } },
    models: { type: "array", items: { type: "object" } },
    defaultModel: { anyOf: [{ type: "object" }, { type: "null" }] },
  },
  required: ["agents", "models"],
} as const

/** 官方 goal 插件的 RPC，只调用：`get` 读会话的当前目标，`changed` 跟着它变。 */
export const OfficialGoal = Rpc.define({
  id: "opencode.goal",
  methods: {
    get: {
      input: sessionInput,
      output: { anyOf: [{ type: "null" }, { type: "object" }] },
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: { sessionID: text, goal: { anyOf: [{ type: "null" }, { type: "object" }] } },
        required: ["sessionID", "goal"],
      },
    },
  },
})

/** 本插件的 RPC：界面读队列、下指令；队列每次落盘后发 `changed`。 */
export const Stages = Rpc.define({
  id: "staged-goals",
  methods: {
    /** 这个会话的阶段队列与跨会话交接计划草稿快照。 */
    get: { input: sessionInput, output: snapshot },
    /** 让当前会话开始起草跨会话交接计划：向会话注入起草提示词。 */
    requestDraft: { input: sessionInput, output: draftAnswer },
    /** 把当前会话里确认过的交接计划草稿派发到新会话。 */
    dispatch: {
      input: {
        type: "object",
        properties: {
          sessionID: text,
          directory: text,
          agent: text,
          model: {
            type: "object",
            properties: { id: text, providerID: text, variant: text },
            required: ["id", "providerID"],
          },
        },
        required: ["sessionID", "agent", "model"],
      },
      output: draftAnswer,
    },
    /** 派发界面可选的模式和模型。 */
    options: { input: sessionInput, output: draftOptions },
    /** 把总目标交给侧通道拆分，然后从第一个阶段开始。 */
    plan: {
      input: {
        type: "object",
        properties: { sessionID: text, directory: text, objective: text },
        required: ["sessionID", "objective"],
      },
      output: answer,
    },
    /** 替换还没开始的阶段，顺序以给的为准。 */
    update: {
      input: {
        type: "object",
        properties: { sessionID: text, pending: { type: "array", items: { type: "object" } } },
        required: ["sessionID", "pending"],
      },
      output: answer,
    },
    /** 跳过当前阶段，接下一个。 */
    skip: { input: sessionInput, output: answer },
    /** 当前阶段达成后不再往下走。 */
    stop: { input: sessionInput, output: answer },
    /** 让停下的队列继续。 */
    resume: { input: sessionInput, output: answer },
    /** 开场阶段完成后确认继续，接上下一个阶段。 */
    confirm: { input: sessionInput, output: answer },
    /** 规划失败后重新规划。 */
    retry: { input: sessionInput, output: answer },
    /** 清掉队列；当前阶段还是会话的目标时一并清除。 */
    discard: { input: sessionInput, output: answer },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: text,
          queue: { anyOf: [queue, { type: "null" }] },
          draft: { anyOf: [draft, { type: "null" }] },
        },
        required: ["sessionID", "queue", "draft"],
      },
    },
  },
})

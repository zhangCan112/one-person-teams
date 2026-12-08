/**
 * 插件对外提供的两个查询方法。自有 Web UI 通过官方公开接口 `rpc.call({ rpcID, method, input })` 调用。
 *
 * 这里用 JSON Schema 而不是 Effect 的 Schema，插件就不必直接依赖 `effect`。
 */
const string = { type: "string" } as const

/** 界面调用时要传的 `rpcID`。 */
export const RPC_ID = "session-tracker"

export const definition = {
  id: RPC_ID,
  methods: {
    /** 某个会话的全部请求记录，按写入先后排。记录不到 1 KiB，所以一次全给。 */
    list: {
      input: { type: "object", properties: { sessionID: string }, required: ["sessionID"], additionalProperties: false },
      output: { type: "array", items: { type: "object" } },
    },
    /** 一份请求头部的全文（系统提示词、工具定义、请求选项）。 */
    head: {
      input: { type: "object", properties: { hash: string }, required: ["hash"], additionalProperties: false },
      output: { type: "object" },
    },
    /**
     * 一份消息快照的全文：某个会话某一刻发出的全部消息，含注入的内容。
     * `seq` 取请求记录的 `snapshot`。最大几百 KiB，界面按需取，一个会话通常只有一两份。
     */
    messages: {
      input: {
        type: "object",
        properties: { sessionID: string, seq: { type: "integer", minimum: 1 } },
        required: ["sessionID", "seq"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
  },
  events: {},
} as const

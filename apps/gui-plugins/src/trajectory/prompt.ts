/**
 * 「轨迹」页签的系统提示词视图：把官方上下文接口
 * `client.experimental.session.contextUsage({ sessionID, includeText: true })` 的返回值
 * 校验并整理成界面要的形状，并决定这份返回体算不算当前会话的、什么时候该重读。
 * 按形状逐项校验：顶层不对就整体不认，单项不对的丢掉，不让一条坏数据弄垮整张表，也绝不抛错。
 */
import type { SessionMessageInfo } from "@opencode/client/promise"

/** 系统提示词的一段：官方给的名字、来源和全文。 */
export type PromptSource = {
  /** 来源的键，例如 `core/instructions`、`plugin/identity`。 */
  readonly source: string
  /** 官方给的名字；指令文件这一段就是文件路径。 */
  readonly label: string
  readonly chars: number
  readonly tokens: number
  /** 全文；请求时没带 `includeText`、或者官方没给，就是 undefined。 */
  readonly text: string | undefined
}

/** 一个工具的定义。 */
export type PromptTool = {
  readonly name: string
  readonly description: string
  /** 参数的 JSON Schema；官方给的 `text` 不是合法 JSON 时是 undefined。 */
  readonly schema: unknown
  readonly chars: number
  readonly tokens: number
}

export type PromptWindow = {
  /** 当前提示词占的词元。 */
  readonly measured: number
  /** 模型上下文窗口的上限；官方没给、或者给的不是一个非负的数，就是 undefined（0 照实保留）。 */
  readonly limit: number | undefined
  /** 到这个量触发压缩；官方没给就是 undefined。 */
  readonly compactionTrigger: number | undefined
  /** 给回复预留的量；官方没给就是 undefined。 */
  readonly reserve: number | undefined
}

export type PromptInfo = {
  /** 官方是实测的（`live`）还是估算的（`estimated`）。 */
  readonly source: "live" | "estimated"
  /** 官方算到会话的第几个序号。 */
  readonly throughSeq: number
  readonly system: readonly PromptSource[]
  readonly tools: readonly PromptTool[]
  /** 当前用的模型；官方没给就是 undefined。 */
  readonly model: { readonly id: string; readonly providerID: string; readonly variant: string | undefined } | undefined
  readonly window: PromptWindow
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
/** 非负的有限数：字符数、词元数和窗口的各个量都按这个认。 */
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0
/** 非负整数：会话序号按这个认。 */
const isSeq = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0

function decodeSource(value: unknown): PromptSource[] {
  if (!isRecord(value)) return []
  const { source, label, chars, tokens, text } = value
  if (typeof source !== "string" || typeof label !== "string") return []
  if (source === "" && label === "") return []
  return [
    {
      source,
      label,
      chars: isCount(chars) ? chars : 0,
      tokens: isCount(tokens) ? tokens : 0,
      text: typeof text === "string" ? text : undefined,
    },
  ]
}

function decodeTool(value: unknown): PromptTool[] {
  if (!isRecord(value)) return []
  const { label, chars, tokens, text } = value
  if (typeof label !== "string" || label === "") return []
  // `text` 是一段 JSON：`{ name, description, inputSchema }`。解不开就描述留空、Schema 留空。
  let description = ""
  let schema: unknown = undefined
  if (typeof text === "string") {
    try {
      const parsed: unknown = JSON.parse(text)
      if (isRecord(parsed)) {
        if (typeof parsed.description === "string") description = parsed.description
        schema = parsed.inputSchema
      }
    } catch {
      // 不是合法 JSON，按上面说的留空。
    }
  }
  return [{ name: label, description, schema, chars: isCount(chars) ? chars : 0, tokens: isCount(tokens) ? tokens : 0 }]
}

function decodeModel(value: unknown): PromptInfo["model"] {
  if (!isRecord(value)) return undefined
  if (typeof value.id !== "string" || typeof value.providerID !== "string") return undefined
  return { id: value.id, providerID: value.providerID, variant: typeof value.variant === "string" ? value.variant : undefined }
}

/**
 * 校验并整理 `contextUsage` 的返回值；顶层形状不对时返回 undefined，单项不对的丢掉。
 * 窗口的数不对只影响窗口自己：系统提示词和工具才是主要内容，不跟着一起丢。
 */
export function decodePrompt(value: unknown): PromptInfo | undefined {
  if (!isRecord(value) || !isRecord(value.prompt) || !isRecord(value.window)) return undefined
  const { prompt, window, throughSeq } = value
  const { source, system, tools } = prompt
  return {
    source: source === "live" ? "live" : "estimated",
    throughSeq: isSeq(throughSeq) ? throughSeq : 0,
    system: Array.isArray(system) ? system.flatMap(decodeSource) : [],
    tools: Array.isArray(tools) ? tools.flatMap(decodeTool) : [],
    model: decodeModel(window.model),
    window: {
      measured: isCount(window.measured) ? window.measured : 0,
      limit: isCount(window.limit) ? window.limit : undefined,
      compactionTrigger: isCount(window.compactionTrigger) ? window.compactionTrigger : undefined,
      reserve: isCount(window.reserve) ? window.reserve : undefined,
    },
  }
}

/** 按工具名找定义；没有提示词、或者没有这个名字，就返回 undefined。 */
export function toolDefinition(prompt: PromptInfo | undefined, name: string): PromptTool | undefined {
  return prompt?.tools.find((tool) => tool.name === name)
}

/** 提示词在界面上的三种样子：还在读、读不到、读到了。 */
export type PromptLoad =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly info: PromptInfo }

const LOADING: PromptLoad = { status: "loading" }
const FAILED: PromptLoad = { status: "failed" }

/**
 * 当前会话的提示词读到了哪一步。`createLatest` 的 `latest` 在换会话后的重读期间、以及重读失败之后，
 * 都还留着上一个会话的返回体：只有 `sessionID` 对得上的才是这个会话的，别的会话的绝不拿去显示。
 * 有了这个会话的返回体就用它（之后一次重读失败也留着上一次读到的）；还没有时，读失败就是 failed，
 * 否则还在读。
 */
export function promptLoad(latest: unknown, error: unknown, sessionID: string | undefined): PromptLoad {
  if (sessionID !== undefined && isRecord(latest) && latest.sessionID === sessionID) {
    const info = decodePrompt(latest)
    return info ? { status: "ready", info } : FAILED
  }
  return error === undefined ? LOADING : FAILED
}

/**
 * 提示词什么时候该重读：这个值变了就重读。换了会话、来了新消息、或者最后一步流完。
 * 只看最后一条消息的 id 不够：助手消息一开始就有 id，流完才补上 `streamed` / `completed`，
 * 窗口的当前占用要到那时才更新。流式输出途中这两个数不变，不会每个字都重读。
 */
export function promptRevision(last: SessionMessageInfo | undefined): string {
  if (!last) return ""
  if (last.type !== "assistant") return last.id
  return `${last.id}:${last.time.streamed ?? ""}:${last.time.completed ?? ""}`
}

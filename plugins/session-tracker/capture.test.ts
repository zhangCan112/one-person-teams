import { describe, expect, test } from "bun:test"
import { fromContext, isExtension, toJson, type ContextEvent } from "./capture"

const base = {
  sessionID: "ses_1",
  agent: "build",
  model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
} as const

function event(overrides: Partial<ContextEvent> = {}): ContextEvent {
  return {
    ...base,
    system: [{ text: "Instructions from: AGENTS.md" }],
    messages: [{ role: "user", content: "hi" }],
    tools: { read: { description: "Read a file", input: { type: "object" } } },
    options: { temperature: 0.7 },
    ...overrides,
  }
}

describe("toJson", () => {
  test("把二进制换成占位，其余照常", () => {
    expect(toJson({ image: new Uint8Array([1, 2, 3]), text: "hi" })).toEqual({ image: "[binary]", text: "hi" })
  })

  test("循环引用不会抛错", () => {
    const value: Record<string, unknown> = { name: "loop" }
    value.self = value
    expect(toJson(value)).toEqual({ name: "loop", self: "[circular]" })
  })

  test("bigint 转成字符串", () => {
    expect(toJson({ n: 10n })).toEqual({ n: "10" })
  })

  test("同一个对象在两处各出现一次不算循环，照常输出", () => {
    const shared = { role: "user", content: "hi" }
    expect(toJson([shared, { inner: shared }])).toEqual([shared, { inner: shared }])
  })
})

describe("fromContext", () => {
  test("头部带全文、哈希和字节数；引用计数从 0 起", () => {
    const { head } = fromContext(event(), 1000)
    expect(head.system).toEqual([{ text: "Instructions from: AGENTS.md" }])
    expect(head.tools).toEqual({ read: { description: "Read a file", input: { type: "object" } } })
    expect(head.options).toEqual({ temperature: 0.7 })
    expect(head.hash).toBe(fromContext(event(), 0).head.hash)
    expect(head.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(head.bytes).toBeGreaterThan(0)
    expect(head.refs).toBe(0)
    expect(head.firstSeen).toBe(1000)
  })

  test("小记录不含消息正文，只记条数、哈希和字节数", () => {
    const { request } = fromContext(event({ messages: [{ role: "user", content: "secret body" }] }), 1000)
    expect(JSON.stringify(request)).not.toContain("secret body")
    expect(request).toMatchObject({
      sessionID: "ses_1",
      agent: "build",
      created: 1000,
      messages: { count: 1, bytes: expect.any(Number) },
    })
    expect(request.messages.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(request).length).toBeLessThan(1024)
  })

  test("头部内容相同就是同一个哈希，消息变了头部不变", () => {
    const first = fromContext(event(), 1)
    const next = fromContext(event({ messages: [{ role: "user", content: "hi" }, { role: "assistant" }] }), 2)
    expect(next.head.hash).toBe(first.head.hash)
    expect(next.request.messages.hash).not.toBe(first.request.messages.hash)
    expect(next.request.messages.count).toBe(2)
  })

  test("头部里键的顺序不同也算同一份", () => {
    const a = fromContext(event({ options: { a: 1, b: 2 } }), 1)
    const b = fromContext(event({ options: { b: 2, a: 1 } }), 1)
    expect(b.head.hash).toBe(a.head.hash)
  })

  test("消息不是数组时条数记 0，不抛错", () => {
    expect(fromContext(event({ messages: undefined }), 1).request.messages.count).toBe(0)
  })

  test("消息正文单独给出，是可存储的 JSON", () => {
    const { messages } = fromContext(event({ messages: [a, { role: "assistant", content: "secret body" }] }), 1)
    expect(messages).toEqual([a, { role: "assistant", content: "secret body" }])
  })
})

const a = { role: "user", content: "a" }
const b = { role: "assistant", content: "b" }

describe("isExtension", () => {
  const capture = (messages: unknown) => fromContext(event({ messages }), 1)

  test("新消息以旧消息开头就是延续", () => {
    const previous = capture([a])
    expect(isExtension({ ...previous.request.messages, messages: previous.messages }, capture([a, b]).messages)).toBe(true)
    expect(isExtension({ ...previous.request.messages, messages: previous.messages }, capture([a]).messages)).toBe(true)
  })

  test("旧消息被改写、删掉或顺序变了就不是延续", () => {
    const previous = capture([a, b])
    const old = { ...previous.request.messages, messages: previous.messages }
    expect(isExtension(old, capture([b, a]).messages)).toBe(false)
    expect(isExtension(old, capture([{ role: "user", content: "summary" }]).messages)).toBe(false)
    expect(isExtension(old, capture([a, { role: "user", content: "rewritten" }, a]).messages)).toBe(false)
  })

  test("旧快照的内容和它记的哈希对不上时不认，宁可另存一份", () => {
    const previous = capture([a])
    const tampered = { count: 1, hash: "0".repeat(64), messages: previous.messages }
    expect(isExtension(tampered, capture([a, b]).messages)).toBe(false)
  })
})

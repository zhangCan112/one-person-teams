import { expect, test } from "bun:test"
import type { AutomationInfo, ModelInfo } from "@opencode/client/promise"
import { checkTargetModel, parseTargetModel, targetModel } from "./target"

test("parses provider/model references with an optional variant", () => {
  expect(parseTargetModel("anthropic/claude-opus-4-6")).toEqual({
    providerID: "anthropic",
    modelID: "claude-opus-4-6",
  })

  expect(parseTargetModel("anthropic/claude-opus-4-6#high")).toEqual({
    providerID: "anthropic",
    modelID: "claude-opus-4-6",
    variant: "high",
  })

  // The first slash ends the provider, so a model ID keeps later slashes.
  expect(parseTargetModel("openrouter/openai/gpt-5#high")).toEqual({
    providerID: "openrouter",
    modelID: "openai/gpt-5",
    variant: "high",
  })
})

test("rejects the shapes the server's schema rejects", () => {
  for (const input of ["", "model", "provider/", "/model", "provider/model#", "provider/model#x#y", "pro#vider/model"])
    expect(parseTargetModel(input)).toBeUndefined()
})

test("reads a prompt target's model, and nothing from the other actions", () => {
  const row = (action: AutomationInfo["action"]) => ({ action }) as AutomationInfo

  expect(
    targetModel(row({ type: "prompt", prompt: "triage", to: { subagent: "helper", model: "test/subagent#low" } })),
  ).toBe("test/subagent#low")

  expect(targetModel(row({ type: "prompt", prompt: "triage", to: { subagent: "helper" } }))).toBeUndefined()

  expect(targetModel(row({ type: "prompt", prompt: "triage", to: { session: "ses_owner" } }))).toBeUndefined()

  expect(targetModel(row({ type: "shell", command: "echo hi" }))).toBeUndefined()
})

// SAFETY: checkTargetModel reads only the fields a target check needs, so the rest of a model row stays default.
const model = (overrides: Partial<ModelInfo> & Pick<ModelInfo, "providerID" | "id">): ModelInfo => ({
  modelID: overrides.id,
  name: overrides.id,
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  variants: [],
  time: { released: 0 },
  cost: [],
  status: "active",
  enabled: true,
  limit: { context: 200_000, output: 8_000 },
  ...overrides,
})

const catalog = [
  model({ providerID: "test", id: "subagent", variants: [{ id: "low" }, { id: "high" }] }),
  model({ providerID: "test", id: "parent" }),
]

test("accepts a model the folder's catalog enables, and its variant", () => {
  expect(checkTargetModel("test/subagent", catalog)).toBeUndefined()

  expect(checkTargetModel("test/subagent#low", catalog)).toBeUndefined()
})

test("reports the reason a model cannot start a run", () => {
  expect(checkTargetModel("not-a-ref", catalog)).toEqual({ type: "format", model: "not-a-ref" })

  expect(checkTargetModel("test/missing", catalog)).toEqual({ type: "unavailable", model: "test/missing" })

  expect(checkTargetModel("test/parent#low", catalog)).toEqual({
    type: "noVariants",
    model: "test/parent",
    variant: "low",
  })

  expect(checkTargetModel("test/subagent#medium", catalog)).toEqual({
    type: "variant",
    model: "test/subagent",
    variant: "medium",
    available: ["low", "high"],
  })
})

test("says nothing while the catalog has not loaded, or the target names no model", () => {
  expect(checkTargetModel("test/missing", undefined)).toBeUndefined()

  expect(checkTargetModel(undefined, catalog)).toBeUndefined()

  expect(checkTargetModel(undefined, undefined)).toBeUndefined()
})

test("treats a disabled model as unavailable, like the server does", () => {
  expect(checkTargetModel("test/retired", [model({ providerID: "test", id: "retired", enabled: false })])).toEqual({
    type: "unavailable",
    model: "test/retired",
  })
})

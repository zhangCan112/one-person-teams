import { describe, expect, test } from "bun:test"
import { expectedRowID, parseDecisionRecord, parseReport, REVIEW_LIMITS } from "./parse"
import { sampleDecisionRecord, sampleReport } from "./test-support"

function decisionReply(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ ...sampleDecisionRecord, ...overrides })
}

function reportReply(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ ...sampleReport, ...overrides })
}

describe("parseDecisionRecord", () => {
  test("reads a clean JSON object and keeps the validated fields", () => {
    const parsed = parseDecisionRecord(decisionReply())
    expect(parsed).toEqual({ ok: true, value: sampleDecisionRecord })
  })

  test("accepts fenced blocks and prose around the JSON object", () => {
    const reply = `Here is the decision record:\n\n\`\`\`json\n${JSON.stringify(sampleDecisionRecord, null, 2)}\n\`\`\`\n\nDone.`
    expect(parseDecisionRecord(reply)).toEqual({ ok: true, value: sampleDecisionRecord })
  })

  test("extracts the object when braces appear in prose or inside strings", () => {
    const reply = `Note {not json} first.\n${JSON.stringify(sampleDecisionRecord)}\nTrailing } text.`
    expect(parseDecisionRecord(reply)).toEqual({ ok: true, value: sampleDecisionRecord })
  })

  test("requires sequential d01-style ids and reports the first mismatch", () => {
    const rows = sampleDecisionRecord.rows.map((row, index) => ({ ...row, id: index === 1 ? "d03" : row.id }))
    expect(parseDecisionRecord(decisionReply({ rows }))).toEqual({
      ok: false,
      error: 'rows[1].id must be "d02" (got "d03")',
    })
    expect(expectedRowID(0)).toBe("d01")
    expect(expectedRowID(99)).toBe("d100")
  })

  test("rejects bad outcomes, missing fields and invalid attention references", () => {
    const badOutcome = sampleDecisionRecord.rows.map((row, index) => (index === 0 ? { ...row, outcome: "done" } : row))
    expect(parseDecisionRecord(decisionReply({ rows: badOutcome }))).toEqual({
      ok: false,
      error: "rows[0].outcome must be one of verified, open, info",
    })

    const missingWhy = sampleDecisionRecord.rows.map((row, index) => (index === 1 ? { ...row, why: undefined } : row))
    expect(parseDecisionRecord(decisionReply({ rows: missingWhy }))).toEqual({
      ok: false,
      error: "rows[1].why must be a string",
    })

    expect(parseDecisionRecord(decisionReply({ attention: [{ rowId: "d99", note: "missing row" }] }))).toEqual({
      ok: false,
      error: 'attention[0].rowId "d99" does not match any row id',
    })
    expect(parseDecisionRecord(decisionReply({ attention: [{ rowId: 3, note: "bad" }] }))).toEqual({
      ok: false,
      error: "attention[0].rowId must be a string or null",
    })
  })

  test("validates the audit shape and checked row count", () => {
    expect(parseDecisionRecord(decisionReply({ audit: { checkedRows: -1, summary: "x" } }))).toEqual({
      ok: false,
      error: "audit.checkedRows must be a non-negative integer",
    })
    expect(parseDecisionRecord(decisionReply({ audit: { checkedRows: 3, summary: "x" } }))).toEqual({
      ok: false,
      error: "audit.checkedRows (3) cannot be larger than the number of rows (2)",
    })
    expect(parseDecisionRecord(decisionReply({ audit: undefined }))).toEqual({
      ok: false,
      error: "audit must be an object",
    })
  })

  test("enforces sane caps with clear errors", () => {
    const many = Array.from({ length: REVIEW_LIMITS.rows + 1 }, (_, index) => ({
      ...sampleDecisionRecord.rows[0],
      id: expectedRowID(index),
    }))
    expect(parseDecisionRecord(decisionReply({ rows: many }))).toEqual({
      ok: false,
      error: `rows has ${REVIEW_LIMITS.rows + 1} items, more than ${REVIEW_LIMITS.rows}`,
    })

    const longEvidence = sampleDecisionRecord.rows.map((row, index) =>
      index === 0 ? { ...row, evidence: "x".repeat(REVIEW_LIMITS.evidence + 1) } : row,
    )
    expect(parseDecisionRecord(decisionReply({ rows: longEvidence }))).toEqual({
      ok: false,
      error: `rows[0].evidence is longer than ${REVIEW_LIMITS.evidence} characters`,
    })
  })

  test("never throws on unreadable replies", () => {
    for (const text of ["", "no json here", '[{"a":1}]', '{"rows":', "null", "{oops}"]) {
      const parsed = parseDecisionRecord(text)
      expect(parsed.ok).toBe(false)
    }
    expect(parseDecisionRecord("{oops}").ok).toBe(false)
    expect(parseDecisionRecord("the reply is huge".repeat(200_000)).ok).toBe(false)
  })
})

describe("parseReport", () => {
  test("reads a clean or fenced report", () => {
    expect(parseReport(reportReply())).toEqual({ ok: true, value: sampleReport })
    const fenced = `\`\`\`json\n${JSON.stringify(sampleReport, null, 2)}\n\`\`\``
    expect(parseReport(fenced)).toEqual({ ok: true, value: sampleReport })
  })

  test("rejects missing arrays, missing fields and bad shapes", () => {
    expect(parseReport(reportReply({ accepted: undefined }))).toEqual({
      ok: false,
      error: "accepted must be an array",
    })
    expect(
      parseReport(
        reportReply({
          accepted: [{ id: "d01", problem: "p", proposal: "x", target: 3 }],
        }),
      ),
    ).toEqual({ ok: false, error: "accepted[0].target must be a string" })
    expect(parseReport(reportReply({ summary: "  " }))).toEqual({
      ok: false,
      error: "summary cannot be empty",
    })
  })

  test("enforces item caps", () => {
    const accepted = Array.from({ length: REVIEW_LIMITS.accepted + 1 }, () => sampleReport.accepted[0])
    expect(parseReport(reportReply({ accepted }))).toEqual({
      ok: false,
      error: `accepted has ${REVIEW_LIMITS.accepted + 1} items, more than ${REVIEW_LIMITS.accepted}`,
    })
  })

  test("never throws on invalid input", () => {
    expect(parseReport("")).toEqual({ ok: false, error: "the reply is empty" })
    expect(parseReport("[]")).toEqual({ ok: false, error: "the reply must be a JSON object" })
    expect(parseReport('{"summary":').ok).toBe(false)
  })
})

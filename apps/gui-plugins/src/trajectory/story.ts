import type { Row } from "./rows"

/** 一行在它所属的步骤组里的位置：组的第一行多留上边距、最后一行多留下边距，竖轨也按它收尾。 */
export type RowDecor = { readonly first: boolean; readonly last: boolean }

const SINGLE: RowDecor = { first: true, last: true }

/**
 * 每一步（步骤行 + 它的行动、子调用、行动摘要）是一组相邻的行。账本靠这组标志决定行之间的间距和竖线：
 * 组内行动连成一条线，组最后一行下面留出和下一步之间的空白。
 * 筛选时表里可能缺了组里的某几行，仍按实际显示的相邻行算。
 */
export function rowDecorations(rows: readonly Row[]): ReadonlyMap<string, RowDecor> {
  const keys: string[] = []
  let previous = ""
  for (const row of rows) {
    let key: string
    switch (row.kind) {
      case "step":
        key = row.id
        break
      case "tool":
        key = `step/${row.messageID}`
        break
      case "subtool":
        key = previous.startsWith("step/") || previous.startsWith("call/") ? previous : `call/${row.call}`
        break
      case "summary":
        if (row.of === "calls" || row.of === "more") key = row.target
        else if (row.of === "subcalls") key = previous.startsWith("step/") || previous.startsWith("call/") ? previous : `call/${row.target}`
        else key = `turn-summary/${row.target}`
        break
      default:
        key = row.id
    }
    keys.push(key)
    previous = key
  }
  const decor = new Map<string, RowDecor>()
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    if (row.kind === "system" || row.kind === "turn" || row.kind === "context" || row.kind === "event") {
      decor.set(row.id, SINGLE)
      continue
    }
    const first = index === 0 || keys[index - 1] !== keys[index]
    const last = index === rows.length - 1 || keys[index + 1] !== keys[index]
    decor.set(row.id, { first, last })
  }
  return decor
}

/** 工具名的去重清单（保持第一次出现的先后），给「N 次行动 · read, grep」这种摘要用。 */
export function uniqueToolNames(names: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const name of names) {
    if (seen.has(name)) continue
    seen.add(name)
    result.push(name)
  }
  return result
}

/** 工具名和次数：「read ×2 · shell ×1」，给「还有 N 次行动」的摘要用。 */
export function countedToolNames(names: readonly string[]): readonly string[] {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, count]) => `${name} ×${count}`)
}

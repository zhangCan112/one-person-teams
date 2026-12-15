// Mermaid 围栏扫描：与界面源码视图共用同一套行号约定（围栏内第一行是第 1 行）。
// 只读内容，不修改模型给的 Markdown；图表注释通过块序号 + 行号对回原始快照。

export interface MermaidBlock {
  /** 围栏内的源码，去掉末尾换行符。 */
  readonly source: string
  /** 按行拆分的源码，从 1 开始编号。 */
  readonly lines: readonly string[]
}

const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})\s*$/

/** 找出 Markdown 里的所有 ```mermaid 围栏，按出现顺序编号（1 起）。 */
export function mermaidBlocks(content: string): MermaidBlock[] {
  const blocks: MermaidBlock[] = []
  let open: { readonly char: string; readonly length: number; readonly info: string; readonly body: string[] } | undefined

  for (const line of content.split(/\r?\n/)) {
    if (!open) {
      const match = OPEN_FENCE.exec(line)
      if (!match) continue
      const fence = match[1]!
      const rest = match[2] ?? ""
      // CommonMark：反引号围栏的 info string 不能再含反引号。
      if (fence[0] === "`" && rest.includes("`")) continue
      open = {
        char: fence[0]!,
        length: fence.length,
        info: (rest.trim().split(/\s+/)[0] ?? "").toLowerCase(),
        body: [],
      }
      continue
    }

    const close = CLOSE_FENCE.exec(line)
    if (close && close[1]![0] === open.char && close[1]!.length >= open.length) {
      if (open.info === "mermaid") {
        const source = open.body.join("\n")
        blocks.push({ source, lines: source.split("\n") })
      }
      open = undefined
      continue
    }

    open.body.push(line)
  }

  return blocks
}

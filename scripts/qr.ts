// 终端里的二维码：给手机扫，直接打开局域网地址。编码用的是官方 `@opencode/util/qr`（上游 `opencode pair` 打印二维码用的同一个模块）。
//
// 和上游的 `renderUnicodeCompact` 不同，这里把深色模块画成方块，而不是留成终端背景色：手机相机在浅色终端主题下
// 也认得出来。每个字符画一列、两行模块。
import { encode } from "@opencode/util/qr"

export function renderQr(text: string, border = 2) {
  const modules = encode(text)
  const size = modules.length
  // 超出范围的模块是 quiet zone，算浅色。每个字符画一列、两行；尺寸是奇数时最下面一行的留白会多一格，
  // 对扫描没有影响。
  const dark = (x: number, y: number) => x >= 0 && x < size && y >= 0 && y < size && modules[y][x]
  const lines: string[] = []
  for (let y = -border; y < size + border; y += 2) {
    let line = ""
    for (let x = -border; x < size + border; x++) {
      const above = dark(x, y)
      const below = dark(x, y + 1)
      line += above ? (below ? "█" : "▀") : below ? "▄" : " "
    }
    lines.push(line)
  }
  return lines.join("\n")
}

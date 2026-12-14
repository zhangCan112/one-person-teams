// 可选诊断探针：PROACTIVE_COMPACTION_PROBE=1 时把条目追加到临时目录的 jsonl 文件。
import { appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PROBE_ENV = "PROACTIVE_COMPACTION_PROBE"
const PROBE_FILE = "opencode-proactive-compaction-probe.jsonl"

export function createProbe(): (entry: Record<string, unknown>) => void {
  return (entry) => {
    if (process.env[PROBE_ENV] !== "1") return
    try {
      appendFileSync(join(tmpdir(), PROBE_FILE), JSON.stringify({ at: Date.now(), ...entry }) + "\n", "utf8")
    } catch {
      // 探针失败静默，绝不影响主流程
    }
  }
}

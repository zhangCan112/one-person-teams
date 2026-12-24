// 结构化对比上游两份 openapi.json；`--schema <标签> <schema 名>` 打印单个 schema 的完整 JSON。
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const repo = "https://raw.githubusercontent.com/anomalyco/opencode"
const cacheDir = join(process.env.TEMP ?? ".", "opencode")
const usage = "用法：bun openapi-diff.ts <旧标签> <新标签> | --schema <标签> <schema 名>"
const normalizeTag = (tag: string) => (tag.startsWith("v") ? tag : `v${tag}`)

async function load(input: string) {
  const tag = normalizeTag(input)
  // 先读缓存，bun 的 fetch 抖动就不影响重跑。
  const cache = join(cacheDir, `openapi-${tag}.json`)
  if (existsSync(cache)) {
    console.log(`[${tag}] 用缓存 ${cache}`)
    return JSON.parse(readFileSync(cache, "utf8")) as any
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${repo}/${tag}/packages/protocol/openapi.json`)
      if (!res.ok) throw new Error(`拉取 ${tag} 失败：${res.status}`)
      const doc = (await res.json()) as any
      try {
        writeFileSync(cache, JSON.stringify(doc))
      } catch {}
      return doc
    } catch (error) {
      if (attempt === 3)
        throw new Error(
          `拉取 ${tag} 连续失败（${(error as Error).message}）。用 PowerShell 手动拉进缓存目录：` +
            `Invoke-WebRequest -UseBasicParsing -Uri "${repo}/${tag}/packages/protocol/openapi.json" -OutFile "${cache}"`,
        )
      console.error(`拉取 ${tag} 失败（第 ${attempt} 次），重试…`)
    }
  }
  throw new Error("unreachable")
}

const args = process.argv.slice(2)
if (args[0] === "--schema") {
  const [, input, name] = args
  if (!input || !name) {
    console.error(usage)
    process.exit(1)
  }
  const doc = await load(input)
  const schema = doc.components?.schemas?.[name]
  if (!schema) {
    const examples = Object.keys(doc.components?.schemas ?? {}).slice(0, 5).join("，")
    console.error(`schema ${name} 不存在于 ${normalizeTag(input)}（例如：${examples}）`)
    process.exit(1)
  }
  console.log(JSON.stringify(schema, null, 2))
  process.exit(0)
}

const [oldInput, newInput] = args
if (!oldInput || !newInput) {
  console.error(usage)
  process.exit(1)
}
const oldTag = normalizeTag(oldInput)
const newTag = normalizeTag(newInput)

const a = await load(oldTag)
const b = await load(newTag)

const pathsOf = (doc: any) => new Set(Object.keys(doc.paths ?? {}))
const schemasOf = (doc: any) => new Set(Object.keys(doc.components?.schemas ?? {}))
const added = (x: Set<string>, y: Set<string>) => [...y].filter((v) => !x.has(v)).sort()
const removed = (x: Set<string>, y: Set<string>) => [...x].filter((v) => !y.has(v)).sort()
const common = (x: Set<string>, y: Set<string>) => [...y].filter((v) => x.has(v)).sort()

console.log(`[${oldTag}] operationId ${countOps(a)} 个 / schema ${schemasOf(a).size} 个`)
console.log(`[${newTag}] operationId ${countOps(b)} 个 / schema ${schemasOf(b).size} 个`)

const pa = pathsOf(a)
const pb = pathsOf(b)
console.log("\n=== 新增路径 ===")
console.log(added(pa, pb).join("\n") || "(无)")
console.log("\n=== 删除路径 ===")
console.log(removed(pa, pb).join("\n") || "(无)")

console.log("\n=== 两边都有的路径，方法集合变化的 ===")
let methodChanges = 0
for (const p of common(pa, pb)) {
  const methodsOf = (doc: any) => new Set(Object.keys(doc.paths[p] ?? {}).filter((m) => m !== "parameters"))
  const add = added(methodsOf(a), methodsOf(b))
  const rem = removed(methodsOf(a), methodsOf(b))
  if (add.length || rem.length) {
    methodChanges++
    console.log(`${p}: +${add.join(",")} -${rem.join(",")}`)
  }
}
if (!methodChanges) console.log("(无)")

const sa = schemasOf(a)
const sb = schemasOf(b)
console.log("\n=== 新增 schema ===")
console.log(added(sa, sb).join("\n") || "(无)")
console.log("\n=== 删除 schema ===")
console.log(removed(sa, sb).join("\n") || "(无)")

// 收集一个 schema 的全部属性名（递归进 allOf/oneOf/anyOf，有限深度）。
function propsOf(schema: any, depth = 0): Map<string, string> {
  const out = new Map<string, string>()
  if (!schema || typeof schema !== "object" || depth > 4) return out
  if (schema.properties) {
    for (const [k, v] of Object.entries<any>(schema.properties)) out.set(k, "$ref" in v ? v.$ref : (v.type ?? "complex"))
  }
  for (const key of ["allOf", "oneOf", "anyOf"]) {
    if (Array.isArray(schema[key])) {
      for (const sub of schema[key]) for (const [k, v] of propsOf(sub, depth + 1)) if (!out.has(k)) out.set(k, v)
    }
  }
  return out
}

console.log("\n=== 两边都有的 schema，顶层属性变化的（+新增 -删除 ~类型变化）===")
let propChanges = 0
for (const name of common(sa, sb)) {
  const pa2 = propsOf(a.components.schemas[name])
  const pb2 = propsOf(b.components.schemas[name])
  const lines: string[] = []
  for (const k of added(new Set(pa2.keys()), new Set(pb2.keys()))) lines.push(`  +${k}: ${pb2.get(k)}`)
  for (const k of removed(new Set(pa2.keys()), new Set(pb2.keys()))) lines.push(`  -${k}`)
  for (const k of common(new Set(pa2.keys()), new Set(pb2.keys()))) if (pa2.get(k) !== pb2.get(k)) lines.push(`  ~${k}: ${pa2.get(k)} -> ${pb2.get(k)}`)
  if (lines.length) {
    propChanges++
    console.log(`${name}:`)
    for (const l of lines) console.log(l)
  }
}
if (!propChanges) console.log("(无)")

console.log("\n=== 局限（结论里要交代）===")
console.log("- 只对比路径、方法集合与 schema 顶层属性：看不见枚举值、required/union、深层嵌套和参数变化。")
console.log("- 事件定义文件不在 openapi 里，需另做逐字节比较。")

function countOps(doc: any): number {
  let n = 0
  for (const p of Object.values<any>(doc.paths ?? {})) {
    for (const m of ["get", "post", "put", "delete", "patch"]) if (p[m]) n++
  }
  return n
}

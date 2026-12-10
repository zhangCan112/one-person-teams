// 结构化对比上游两份 openapi.json。用法：bun openapi-diff.ts <旧标签> <新标签>
// 例：bun openapi-diff.ts v2.4.6 v2.5.1
// 输出六块：新增/删除路径、既有路径方法集合变化、新增/删除 schema、既有 schema 顶层属性变化。
// 已知局限：顶层属性对比看不见枚举值变化与深层嵌套；事件定义文件要单独逐字节比较（见 references/method-openapi.md）。
const repo = "https://raw.githubusercontent.com/anomalyco/opencode"

const [oldTag, newTag] = process.argv.slice(2)
if (!oldTag || !newTag) {
  console.error("用法：bun openapi-diff.ts <旧标签> <新标签>")
  process.exit(1)
}

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const cacheDir = join(process.env.TEMP ?? ".", "opencode")

async function load(tag: string) {
  // 先读缓存（方法文档的工作流会把拉过的文件存这里），bun 的 fetch 抖动就不影响重跑。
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

function countOps(doc: any): number {
  let n = 0
  for (const p of Object.values<any>(doc.paths ?? {})) {
    for (const m of ["get", "post", "put", "delete", "patch"]) if (p[m]) n++
  }
  return n
}

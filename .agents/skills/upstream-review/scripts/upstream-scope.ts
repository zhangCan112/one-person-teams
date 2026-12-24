// 解析上次评审版本、拷贝基线、本地版本对齐状态与上游最新主线稳定版。
// 用法：bun .agents/skills/upstream-review/scripts/upstream-scope.ts [vX.Y.Z]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../../../..")
const RELEASES = "https://github.com/anomalyco/opencode/releases"
const ATOM = "https://github.com/anomalyco/opencode/releases.atom"
const NPM_SCHEMA = "https://registry.npmjs.org/@opencode/schema"
const API_LATEST = "https://api.github.com/repos/anomalyco/opencode/releases/latest"
const CODELOAD = "https://codeload.github.com/anomalyco/opencode/tar.gz/refs/tags"

export type StableVersion = [number, number, number]

export function parseStableVersion(value: string): StableVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim())
  if (!match) return undefined
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function normalizeStableTag(value: string): string | undefined {
  const parsed = parseStableVersion(value)
  return parsed ? `v${parsed.join(".")}` : undefined
}

export function compareStable(a: string, b: string): number {
  const left = parseStableVersion(a)
  const right = parseStableVersion(b)
  if (!left || !right) throw new Error(`not a mainline stable version: ${!left ? a : b}`)
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index]! - right[index]!
  return 0
}

export function maxStable(tags: readonly string[]): string | undefined {
  const stable = tags.map(normalizeStableTag).filter((tag): tag is string => tag !== undefined)
  if (!stable.length) return undefined
  stable.sort(compareStable)
  return stable.at(-1)
}

export function stableTagsInReleasesPage(html: string): string[] {
  return [...html.matchAll(/\/releases\/tag\/(v\d+\.\d+\.\d+)(?=["'/?#]|$)/g)].map((match) => match[1]!)
}

export function stableTagsInAtom(xml: string): string[] {
  return [
    ...[...xml.matchAll(/<title[^>]*>\s*(v\d+\.\d+\.\d+)\s*<\/title>/g)].map((match) => match[1]!),
    ...[...xml.matchAll(/\/releases\/tag\/(v\d+\.\d+\.\d+)(?=["'/?#]|$)/g)].map((match) => match[1]!),
  ]
}

export function stableTagFromNpm(body: string): string | undefined {
  try {
    const latest = (JSON.parse(body) as { "dist-tags"?: { latest?: unknown } })["dist-tags"]?.latest
    return typeof latest === "string" ? normalizeStableTag(latest) : undefined
  } catch {
    return undefined
  }
}

export function stableTagFromApi(body: string): string | undefined {
  try {
    const tag = (JSON.parse(body) as { tag_name?: unknown }).tag_name
    return typeof tag === "string" ? normalizeStableTag(tag) : undefined
  } catch {
    return undefined
  }
}

export type Fetcher = (url: string) => Promise<string>

export type LatestSource = { source: string; tag: string }

/** 主线稳定版从 GitHub releases 页、Atom、npm registry、最后 api.github.com 依次确认，取最高主线 `vX.Y.Z`。 */
export async function resolveLatestStable(fetchText: Fetcher): Promise<{ tag: string; seen: LatestSource[] }> {
  const sources: { name: string; url: string; read: (body: string) => string[] }[] = [
    { name: "releases", url: RELEASES, read: stableTagsInReleasesPage },
    { name: "atom", url: ATOM, read: stableTagsInAtom },
    {
      name: "npm",
      url: NPM_SCHEMA,
      read: (body) => {
        const tag = stableTagFromNpm(body)
        return tag ? [tag] : []
      },
    },
  ]
  const seen: LatestSource[] = []
  const errors: string[] = []
  const collect = async (list: typeof sources) => {
    for (const source of list) {
      try {
        const tag = maxStable(source.read(await fetchText(source.url)))
        if (tag) seen.push({ source: source.name, tag })
        else errors.push(`${source.name}: 没有 vX.Y.Z`)
      } catch (error) {
        errors.push(`${source.name}: ${(error as Error).message}`)
      }
    }
  }
  await collect(sources)
  if (!seen.length)
    await collect([
      {
        name: "api.github.com",
        url: API_LATEST,
        read: (body) => {
          const tag = stableTagFromApi(body)
          return tag ? [tag] : []
        },
      },
    ])
  if (!seen.length) throw new Error(`无法确定上游最新主线稳定版（${errors.join("；")}）`)
  return { tag: maxStable(seen.map((entry) => entry.tag))!, seen }
}

export async function tagExistsOnCodeload(
  tag: string,
  head: (url: string) => Promise<number | undefined> = defaultHead,
): Promise<boolean | undefined> {
  const status = await head(`${CODELOAD}/${tag}`)
  if (status === 404) return false
  if (status !== undefined && status >= 200 && status < 400) return true
  return undefined
}

async function defaultFetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; opt-harness upstream-review)" },
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error(`${response.status}`)
  return await response.text()
}

async function defaultHead(url: string): Promise<number | undefined> {
  try {
    const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(20000) })
    return response.status
  } catch {
    return undefined
  }
}

export type ReviewDoc = { file: string; tag: string }

export function latestReview(root = ROOT): ReviewDoc | undefined {
  const docs = join(root, "docs")
  const entries = readdirSync(docs)
    .map((file) => {
      const match = /^upstream-(v?\d+\.\d+\.\d+)-review\.md$/.exec(file)
      if (!match) return undefined
      return { file: `docs/${file}`, tag: normalizeStableTag(match[1]!)!, mtime: statSync(join(docs, file)).mtimeMs }
    })
    .filter((entry): entry is { file: string; tag: string; mtime: number } => entry !== undefined)
    .sort((a, b) => compareStable(b.tag, a.tag))
  if (!entries.length) return undefined
  const newest = entries[0]!
  const byMtime = [...entries].sort((a, b) => b.mtime - a.mtime)[0]!
  if (byMtime.file !== newest.file)
    console.warn(`注意：修改时间最新的是 ${byMtime.file}（${byMtime.tag}），按文件名版本号最高取 ${newest.file}（${newest.tag}）。`)
  return { file: newest.file, tag: newest.tag }
}

export function readNotices(root = ROOT): { baseline?: string; copiedApps: string[] } {
  const text = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")
  const baseline = /来源版本[^\n]*?\bv(\d+\.\d+\.\d+)\b/.exec(text)?.[1]
  const copiedApps = [...text.matchAll(/^\|\s*`(apps\/[^`]+)`\s*\|/gm)].map((match) => match[1]!)
  return { baseline: baseline ? `v${baseline}` : undefined, copiedApps }
}

export type LocalState = {
  catalog: Record<string, string>
  catalogTags: string[]
  appVersion?: string
  copiedVersions: { path: string; version?: string }[]
}

export function readLocalState(root = ROOT): LocalState {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    workspaces?: { catalog?: Record<string, string> }
  }
  const catalog = Object.fromEntries(
    Object.entries(pkg.workspaces?.catalog ?? {}).filter(([name]) => name.startsWith("@opencode/")),
  )
  const catalogTags = [...new Set(Object.values(catalog).map(normalizeStableTag).filter((tag): tag is string => tag !== undefined))]
  const copiedVersions = readNotices(root).copiedApps.map((path) => {
    const file = join(root, path, "package.json")
    const version = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version
      : undefined
    return { path, version }
  })
  const appVersion = copiedVersions.find((entry) => entry.path === "apps/app")?.version
  return { catalog, catalogTags, appVersion, copiedVersions }
}

export function readLocalServerVersion(): string | undefined {
  const candidates: string[][] =
    process.platform === "win32"
      ? [
          ["cmd", "/c", "opencode", "--version"],
          ["opencode.cmd", "--version"],
          ["opencode", "--version"],
        ]
      : [["opencode", "--version"]]
  for (const command of candidates) {
    try {
      const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" })
      const match = /\bv?(\d+\.\d+\.\d+)\b/.exec(`${result.stdout.toString()} ${result.stderr.toString()}`)
      if (result.exitCode === 0 && match) return `v${match[1]}`
    } catch {}
  }
  return undefined
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length > 1) {
    console.error("用法：bun .agents/skills/upstream-review/scripts/upstream-scope.ts [vX.Y.Z]")
    process.exit(1)
  }
  const requested = args[0]
  const requestedTag = requested ? normalizeStableTag(requested) : undefined
  if (requested && !requestedTag) {
    console.error(`只接受主线稳定版 vX.Y.Z：${requested}`)
    process.exit(1)
  }

  const review = latestReview()
  const notices = readNotices()
  const local = readLocalState()
  const server = readLocalServerVersion()

  console.log(`上次评审：${review ? `${review.tag}（${review.file}）` : "无"}`)
  console.log(`拷贝基线：${notices.baseline ?? "未找到"}（THIRD_PARTY_NOTICES.md，不参与对齐）`)
  console.log(`本机 server：${server ?? "未取到（opencode --version 失败）"}`)
  console.log(`catalog @opencode/*：${local.catalogTags.length === 1 ? local.catalogTags[0] : JSON.stringify(local.catalog)}`)
  console.log(
    `拷贝工作区包：${local.copiedVersions.map((entry) => `${entry.path}=${entry.version ?? "未取到"}`).join("，") || "无"}`,
  )

  const catalogTag = local.catalogTags.length === 1 ? local.catalogTags[0] : undefined
  const workspaceAligned =
    catalogTag !== undefined &&
    local.copiedVersions.length > 0 &&
    local.copiedVersions.every((entry) => entry.version !== undefined && normalizeStableTag(entry.version) === catalogTag)
  const aligned =
    server !== undefined &&
    catalogTag !== undefined &&
    local.appVersion !== undefined &&
    normalizeStableTag(local.appVersion) === catalogTag &&
    server === catalogTag
  console.log(`版本对齐状态：${aligned ? "对齐" : "不一致"}`)
  if (!workspaceAligned)
    console.log(`注意：拷贝工作区包版本与 catalog @opencode/*（${catalogTag ?? "混合"}）不一致。`)
  if (review && server && compareStable(server, review.tag) < 0)
    console.log(`注意：本机 server ${server} 低于上次评审版本 ${review.tag}；评审可以领先于服务器，但在对齐报告里标注异常。`)

  let target: string
  if (requestedTag) {
    target = requestedTag
    console.log(`目标版本：${target}（用户点名）`)
  } else {
    try {
      const latest = await resolveLatestStable(defaultFetchText)
      console.log(`上游最新主线稳定版：${latest.tag}（来源：${latest.seen.map((entry) => `${entry.source} ${entry.tag}`).join("，")}）`)
      const exists = await tagExistsOnCodeload(latest.tag)
      if (exists === false) {
        console.error(`codeload 返回 404：${latest.tag} 标签不存在。`)
        process.exit(1)
      }
      target = latest.tag
    } catch (error) {
      console.error((error as Error).message)
      console.error("网络不可用时可把用户点名的版本作为参数传入；不要拿本机 server 版本当上游最新版。")
      process.exit(1)
    }
  }

  if (!review) {
    console.log(`评审区间：首次评审 → ${target}`)
    console.log("下一步：抓取区间内每个 release 的 notes 原文，再进 Step 2。")
    return
  }
  if (compareStable(target, review.tag) <= 0) {
    console.log(`自检门：目标版本 ${target} ≤ 上次评审版本 ${review.tag}。上游没有超出已评审范围的新版本，停止。`)
    return
  }
  console.log(`评审区间：${review.tag} → ${target}`)
  console.log("下一步：抓取区间内每个 release 的 notes 原文，再进 Step 2。")
}

if (import.meta.main) await main()

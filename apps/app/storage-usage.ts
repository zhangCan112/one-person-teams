// Measures the disk footprint of OpenCode's local data directories for the Storage cleanup settings page.
// Only file-system metadata (sizes) is read; no OpenCode state file or database content is opened.
import { execSync } from "node:child_process"
import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

export type StorageUsage = {
  readonly totalBytes: number
  readonly databaseBytes: number
  readonly snapshotBytes: number
  readonly otherBytes: number
  readonly measuredAt: number
}

type Paths = {
  readonly data: string
}

let cachedPaths: { value: Paths; at: number } | undefined

function fallbackPaths(): Paths {
  const home = homedir()
  const xdg = (name: string, fallback: string) => process.env[name]?.trim() || join(home, fallback)

  return {
    data: join(xdg("XDG_DATA_HOME", ".local/share"), "opencode"),
  }
}

function resolvePaths(): Paths {
  if (cachedPaths && Date.now() - cachedPaths.at < 5 * 60_000) return cachedPaths.value

  const fallback = fallbackPaths()
  let value = fallback

  try {
    const output = execSync("opencode debug paths", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      windowsHide: true,
    })
    const parsed = new Map<string, string>()

    for (const line of output.split(/\r?\n/)) {
      const index = line.search(/\s/)
      if (index <= 0) continue
      parsed.set(line.slice(0, index), line.slice(index).trim())
    }

    value = { data: parsed.get("data") || fallback.data }
  } catch {
    // The public CLI may be unavailable (for example in a packaged environment); fall back to the standard paths.
  }

  cachedPaths = { value, at: Date.now() }
  return value
}

type Measured = { readonly totalBytes: number; readonly topLevel: Readonly<Record<string, number>> }

async function measureDirectory(root: string): Promise<Measured> {
  const topLevel: Record<string, number> = {}
  let totalBytes = 0
  const stack: Array<{ directory: string; top?: string }> = [{ directory: root }]

  while (stack.length > 0) {
    const current = stack.pop()!
    let entries
    try {
      entries = await readdir(current.directory, { withFileTypes: true })
    } catch {
      continue
    }

    const files: Array<{ path: string; top: string }> = []

    for (const entry of entries) {
      const path = join(current.directory, entry.name)
      const top = current.top ?? entry.name

      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) stack.push({ directory: path, top })
      else if (entry.isFile()) files.push({ path, top })
    }

    for (let offset = 0; offset < files.length; offset += 32) {
      const batch = files.slice(offset, offset + 32)
      const stats = await Promise.all(
        batch.map((file) =>
          stat(file.path).then(
            (info) => info.size,
            () => 0,
          ),
        ),
      )

      for (let index = 0; index < batch.length; index++) {
        const size = stats[index] ?? 0
        const top = batch[index]?.top ?? ""
        totalBytes += size
        topLevel[top] = (topLevel[top] ?? 0) + size
      }
    }
  }

  return { totalBytes, topLevel }
}

let cachedUsage: { value: StorageUsage; at: number } | undefined

export async function storageUsage(refresh = false): Promise<StorageUsage> {
  if (!refresh && cachedUsage && Date.now() - cachedUsage.at < 30_000) return cachedUsage.value

  const paths = resolvePaths()
  const data = await measureDirectory(paths.data)

  let databaseBytes = 0
  for (const [name, bytes] of Object.entries(data.topLevel)) {
    if (name === "opencode.db" || name.startsWith("opencode.db-")) databaseBytes += bytes
  }

  const snapshotBytes = data.topLevel.snapshot ?? 0
  const value: StorageUsage = {
    totalBytes: data.totalBytes,
    databaseBytes,
    snapshotBytes,
    otherBytes: Math.max(0, data.totalBytes - databaseBytes - snapshotBytes),
    measuredAt: Date.now(),
  }

  cachedUsage = { value, at: Date.now() }
  return value
}

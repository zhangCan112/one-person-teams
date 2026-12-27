import { afterEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import {
  basicAuthorization,
  ensureManagedServiceUrl,
  managedServiceAuthorization,
  normalizeServiceUrl,
} from "./opencode-service"

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function fakeOpencode(windows: string[], posix: string[]): { dir: string; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(tmpdir(), "opt-opencode-service-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const script =
    process.platform === "win32"
      ? ["@echo off", ...windows, ""].join("\r\n")
      : ["#!/bin/sh", ...posix, ""].join("\n")
  const file = join(dir, process.platform === "win32" ? "opencode.cmd" : "opencode")
  writeFileSync(file, script)
  if (process.platform !== "win32") chmodSync(file, 0o755)
  const pathKey = Object.keys(process.env).find((name) => /^path$/i.test(name)) ?? "PATH"
  const env: NodeJS.ProcessEnv = { ...process.env, [pathKey]: `${dir}${delimiter}${process.env[pathKey] ?? ""}` }
  delete env.OPENCODE_SERVER_URL
  return { dir, env }
}

function serveUpstream(): number {
  const upstream = Bun.serve({ port: 0, fetch: () => new Response("ok") })
  cleanups.push(() => upstream.stop(true))
  return upstream.port
}

test("normalizeServiceUrl takes the first URL, makes 0.0.0.0 reachable and strips trailing slashes", () => {
  expect(normalizeServiceUrl("http://0.0.0.0:28894\n")).toBe("http://127.0.0.1:28894")
  expect(normalizeServiceUrl("log line\n  http://127.0.0.1:1234/  \n")).toBe("http://127.0.0.1:1234")
  expect(normalizeServiceUrl("https://localhost:4443///")).toBe("https://localhost:4443")
  expect(normalizeServiceUrl("no address here")).toBeUndefined()
})

test("ensureManagedServiceUrl returns a reachable status URL without starting the service", async () => {
  const port = serveUpstream()
  const { dir, env } = fakeOpencode(
    [
      'if "%1"=="service" if "%2"=="status" (',
      `  echo http://0.0.0.0:${port}`,
      "  exit /b 0",
      ")",
      'if "%1"=="service" if "%2"=="start" (',
      '  echo start>>"%~dp0starts"',
      "  exit /b 0",
      ")",
      "exit /b 1",
    ],
    [
      'dir=$(dirname "$0")',
      'if [ "$1" = "service" ] && [ "$2" = "status" ]; then',
      `  echo "http://0.0.0.0:${port}"`,
      "  exit 0",
      "fi",
      'if [ "$1" = "service" ] && [ "$2" = "start" ]; then',
      '  echo start >> "$dir/starts"',
      "  exit 0",
      "fi",
      "exit 1",
    ],
  )
  const logs: string[] = []
  const url = await ensureManagedServiceUrl(env, (message) => logs.push(message))
  expect(url).toBe(`http://127.0.0.1:${port}`)
  expect(logs).toEqual([])
  expect(existsSync(join(dir, "starts"))).toBe(false)
})

test("ensureManagedServiceUrl starts a stopped service, logs the attempt once, then returns without logging", async () => {
  const port = serveUpstream()
  const { dir, env } = fakeOpencode(
    [
      'if "%1"=="service" if "%2"=="status" (',
      '  if exist "%~dp0started" (',
      `    echo http://0.0.0.0:${port}`,
      "    exit /b 0",
      "  )",
      "  exit /b 1",
      ")",
      'if "%1"=="service" if "%2"=="start" (',
      '  type nul > "%~dp0started"',
      '  echo start>>"%~dp0starts"',
      "  exit /b 0",
      ")",
      "exit /b 1",
    ],
    [
      'dir=$(dirname "$0")',
      'if [ "$1" = "service" ] && [ "$2" = "status" ]; then',
      `  if [ -f "$dir/started" ]; then echo "http://0.0.0.0:${port}"; exit 0; fi`,
      "  exit 1",
      "fi",
      'if [ "$1" = "service" ] && [ "$2" = "start" ]; then',
      '  : > "$dir/started"',
      '  echo start >> "$dir/starts"',
      "  exit 0",
      "fi",
      "exit 1",
    ],
  )
  const logs: string[] = []
  expect(await ensureManagedServiceUrl(env, (message) => logs.push(message))).toBe(`http://127.0.0.1:${port}`)
  expect(logs.some((line) => line.includes("opencode service start"))).toBe(true)
  const starts = readFileSync(join(dir, "starts"), "utf8")

  logs.length = 0
  expect(await ensureManagedServiceUrl(env, (message) => logs.push(message))).toBe(`http://127.0.0.1:${port}`)
  expect(logs).toEqual([])
  expect(readFileSync(join(dir, "starts"), "utf8")).toBe(starts)
})

test("ensureManagedServiceUrl starts the service when status reports an unreachable URL", async () => {
  const port = serveUpstream()
  const { dir, env } = fakeOpencode(
    [
      'if "%1"=="service" if "%2"=="status" (',
      '  if exist "%~dp0started" (',
      `    echo http://0.0.0.0:${port}`,
      "    exit /b 0",
      "  )",
      "  echo http://127.0.0.1:1",
      "  exit /b 0",
      ")",
      'if "%1"=="service" if "%2"=="start" (',
      '  type nul > "%~dp0started"',
      "  exit /b 0",
      ")",
      "exit /b 1",
    ],
    [
      'dir=$(dirname "$0")',
      'if [ "$1" = "service" ] && [ "$2" = "status" ]; then',
      `  if [ -f "$dir/started" ]; then echo "http://0.0.0.0:${port}"; exit 0; fi`,
      '  echo "http://127.0.0.1:1"',
      "  exit 0",
      "fi",
      'if [ "$1" = "service" ] && [ "$2" = "start" ]; then',
      '  : > "$dir/started"',
      "  exit 0",
      "fi",
      "exit 1",
    ],
  )
  const logs: string[] = []
  expect(await ensureManagedServiceUrl(env, (message) => logs.push(message))).toBe(`http://127.0.0.1:${port}`)
  expect(existsSync(join(dir, "started"))).toBe(true)
  expect(logs.some((line) => line.includes("opencode service start"))).toBe(true)
})

test(
  "ensureManagedServiceUrl rejects with the CLI output when service start fails",
  async () => {
    const { env } = fakeOpencode(
      [
        'if "%1"=="service" if "%2"=="status" (',
        "  echo fake status reason GAMMA 1>&2",
        "  exit /b 1",
        ")",
        'if "%1"=="service" if "%2"=="start" (',
        "  echo fake start stderr reason ALPHA 1>&2",
        "  echo fake start stdout reason BETA",
        "  exit /b 7",
        ")",
        "exit /b 1",
      ],
      [
        'if [ "$1" = "service" ] && [ "$2" = "status" ]; then',
        '  echo "fake status reason GAMMA" >&2',
        "  exit 1",
        "fi",
        'if [ "$1" = "service" ] && [ "$2" = "start" ]; then',
        '  echo "fake start stderr reason ALPHA" >&2',
        '  echo "fake start stdout reason BETA"',
        "  exit 7",
        "fi",
        "exit 1",
      ],
    )
    const logs: string[] = []
    const before = Date.now()
    const error = await ensureManagedServiceUrl(env, (message) => logs.push(message)).then(
      () => undefined,
      (reason: unknown) => reason,
    )
    const elapsed = Date.now() - before
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain("opencode service start")
    expect(message).toContain("fake start stderr reason ALPHA")
    expect(message).toContain("fake start stdout reason BETA")
    expect(message).toContain("fake status reason GAMMA")
    expect(message).toMatch(/exit code 7|退出码 7/)
    expect(elapsed).toBeLessThan(10_000)
    expect(logs.some((line) => line.includes("opencode service start"))).toBe(true)
  },
  15_000,
)

test("basicAuthorization uses the server's fixed opencode username", () => {
  expect(basicAuthorization("s3cret")).toBe(`Basic ${Buffer.from("opencode:s3cret").toString("base64")}`)
})

test("managedServiceAuthorization asks the public CLI for the service password", () => {
  const { env } = fakeOpencode(
    [
      'if "%1"=="service" if "%2"=="get" if "%3"=="password" (',
      "  echo secret",
      "  exit /b 0",
      ")",
      "exit /b 1",
    ],
    [
      'if [ "$1" = "service" ] && [ "$2" = "get" ] && [ "$3" = "password" ]; then',
      "  echo secret",
      "  exit 0",
      "fi",
      "exit 1",
    ],
  )
  expect(managedServiceAuthorization(env)).toBe(basicAuthorization("secret"))
})

test("managedServiceAuthorization returns undefined when the CLI cannot provide a password", () => {
  const { env } = fakeOpencode(["exit /b 1"], ["exit 1"])
  expect(managedServiceAuthorization(env)).toBeUndefined()
})

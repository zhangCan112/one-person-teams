import { afterEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { ensureManagedServiceUrl, managedServiceAuthorization, normalizeServiceUrl } from "./opencode-service"

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

test("normalizeServiceUrl takes the first URL and makes 0.0.0.0 reachable", () => {
  expect(normalizeServiceUrl("http://0.0.0.0:28894\n")).toBe("http://127.0.0.1:28894")
  expect(normalizeServiceUrl("log line\n  http://127.0.0.1:1234/  \n")).toBe("http://127.0.0.1:1234")
  expect(normalizeServiceUrl("no address here")).toBeUndefined()
})

test("ensureManagedServiceUrl asks the CLI for the address and starts the service when it is not running", async () => {
  const upstream = Bun.serve({ port: 0, fetch: () => new Response("ok") })
  cleanups.push(() => upstream.stop(true))

  const dir = mkdtempSync(join(tmpdir(), "opt-opencode-service-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

  const script =
    process.platform === "win32"
      ? [
          "@echo off",
          'if "%1"=="service" if "%2"=="status" (',
          '  if exist "%~dp0started" (',
          `    echo http://0.0.0.0:${upstream.port}`,
          "    exit /b 0",
          "  )",
          "  exit /b 1",
          ")",
          'if "%1"=="service" if "%2"=="start" (',
          '  type nul > "%~dp0started"',
          "  exit /b 0",
          ")",
          "exit /b 1",
          "",
        ].join("\r\n")
      : [
          "#!/bin/sh",
          'dir=$(dirname "$0")',
          'if [ "$1" = "service" ] && [ "$2" = "status" ]; then',
          '  if [ -f "$dir/started" ]; then echo "http://0.0.0.0:' + upstream.port + '"; exit 0; fi',
          "  exit 1",
          "fi",
          'if [ "$1" = "service" ] && [ "$2" = "start" ]; then',
          '  : > "$dir/started"',
          "  exit 0",
          "fi",
          "exit 1",
          "",
        ].join("\n")
  const file = join(dir, process.platform === "win32" ? "opencode.cmd" : "opencode")
  writeFileSync(file, script)
  if (process.platform !== "win32") chmodSync(file, 0o755)

  const pathKey = Object.keys(process.env).find((name) => /^path$/i.test(name)) ?? "PATH"
  const env: NodeJS.ProcessEnv = { ...process.env, [pathKey]: `${dir}${delimiter}${process.env[pathKey] ?? ""}` }
  delete env.OPENCODE_SERVER_URL

  const logs: string[] = []
  const url = await ensureManagedServiceUrl(env, (message) => logs.push(message))
  expect(url).toBe(`http://127.0.0.1:${upstream.port}`)
  expect(existsSync(join(dir, "started"))).toBe(true)
  expect(logs.some((line) => line.includes("opencode service start"))).toBe(true)

  logs.length = 0
  expect(await ensureManagedServiceUrl(env, (message) => logs.push(message))).toBe(`http://127.0.0.1:${upstream.port}`)
  expect(logs).toHaveLength(0)
})

test("managedServiceAuthorization reads the service password through the public CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "opt-opencode-auth-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const script =
    process.platform === "win32"
      ? [
          "@echo off",
          'if "%1"=="service" if "%2"=="get" if "%3"=="password" (',
          "  echo secret",
          "  exit /b 0",
          ")",
          "exit /b 1",
          "",
        ].join("\r\n")
      : [
          "#!/bin/sh",
          'if [ "$1" = "service" ] && [ "$2" = "get" ] && [ "$3" = "password" ]; then',
          "  echo secret",
          "  exit 0",
          "fi",
          "exit 1",
          "",
        ].join("\n")
  const file = join(dir, process.platform === "win32" ? "opencode.cmd" : "opencode")
  writeFileSync(file, script)
  if (process.platform !== "win32") chmodSync(file, 0o755)
  const pathKey = Object.keys(process.env).find((name) => /^path$/i.test(name)) ?? "PATH"
  const env: NodeJS.ProcessEnv = { ...process.env, [pathKey]: `${dir}${delimiter}${process.env[pathKey] ?? ""}` }
  expect(managedServiceAuthorization(env)).toBe(`Basic ${Buffer.from("opencode:secret").toString("base64")}`)
})

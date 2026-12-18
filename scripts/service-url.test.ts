import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { basicAuthorization, managedServiceAuthorization } from "./service-url"

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function fakeOpencode(windowsBody: string, posixBody: string): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), "opt-service-url-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const script =
    process.platform === "win32"
      ? ["@echo off", windowsBody, "exit /b 0", ""].join("\r\n")
      : ["#!/bin/sh", posixBody, "exit 0", ""].join("\n")
  const file = join(dir, process.platform === "win32" ? "opencode.cmd" : "opencode")
  writeFileSync(file, script)
  if (process.platform !== "win32") chmodSync(file, 0o755)
  const pathKey = Object.keys(process.env).find((name) => /^path$/i.test(name)) ?? "PATH"
  return { ...process.env, [pathKey]: `${dir}${delimiter}${process.env[pathKey] ?? ""}` }
}

test("basicAuthorization uses the server's fixed opencode username", () => {
  expect(basicAuthorization("s3cret")).toBe(`Basic ${Buffer.from("opencode:s3cret").toString("base64")}`)
})

test("managedServiceAuthorization asks the public CLI for the service password", () => {
  const env = fakeOpencode(
    'if "%1"=="service" if "%2"=="get" if "%3"=="password" echo secret',
    'if [ "$1" = service ] && [ "$2" = get ] && [ "$3" = password ]; then echo secret; fi',
  )
  expect(managedServiceAuthorization(env)).toBe(basicAuthorization("secret"))
})

test("managedServiceAuthorization returns undefined when the CLI does not support the command", () => {
  const failed: NodeJS.ProcessEnv = { ...process.env }
  const pathKey = Object.keys(process.env).find((name) => /^path$/i.test(name)) ?? "PATH"
  const dir = mkdtempSync(join(tmpdir(), "opt-service-url-missing-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  failed[pathKey] = dir
  expect(managedServiceAuthorization(failed)).toBeUndefined()
})

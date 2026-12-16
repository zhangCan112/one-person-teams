import { describe, expect, test } from "bun:test"
import {
  describeRegistryConfig,
  normalizeRegistryUrl,
  registryAuthPrefix,
  removeRegistryConfig,
  setRegistryConfig,
} from "./registry-config.ts"

const authLine = (host: string, user: string, password: string) =>
  `//${host}/:_auth=${Buffer.from(`${user}:${password}`).toString("base64")}`

describe("normalizeRegistryUrl", () => {
  test("accepts standard http/https root addresses and adds a trailing slash", () => {
    expect(normalizeRegistryUrl("https://registry.example.com").href).toBe("https://registry.example.com/")
    expect(normalizeRegistryUrl(" https://registry.example.com/repository/npm ").href).toBe(
      "https://registry.example.com/repository/npm/",
    )
    expect(normalizeRegistryUrl("http://127.0.0.1:4873/").href).toBe("http://127.0.0.1:4873/")
  })

  test("rejects non-registry addresses and embedded credentials", () => {
    expect(() => normalizeRegistryUrl("")).toThrow()
    expect(() => normalizeRegistryUrl("not a url")).toThrow()
    expect(() => normalizeRegistryUrl("ftp://registry.example.com/")).toThrow()
    expect(() => normalizeRegistryUrl("https://user:pass@registry.example.com/")).toThrow()
    expect(() => normalizeRegistryUrl("https://registry.example.com/?x=1")).toThrow()
  })
})

describe("registryAuthPrefix", () => {
  test("includes port and path with a trailing slash", () => {
    expect(registryAuthPrefix(normalizeRegistryUrl("https://registry.example.com/repository/npm"))).toBe(
      "//registry.example.com/repository/npm/",
    )
    expect(registryAuthPrefix(normalizeRegistryUrl("http://127.0.0.1:4873/"))).toBe("//127.0.0.1:4873/")
  })
})

describe("setRegistryConfig", () => {
  test("writes the registry and Basic auth line", () => {
    const content = setRegistryConfig("", {
      url: "https://registry.example.com/repository/npm/",
      auth: { username: "alice", password: "s3cret" },
    })

    expect(content).toBe(
      [
        "registry=https://registry.example.com/repository/npm/",
        `//registry.example.com/repository/npm/:_auth=${Buffer.from("alice:s3cret").toString("base64")}`,
        "",
      ].join("\n"),
    )
  })

  test("writes only the registry when no auth is given", () => {
    expect(setRegistryConfig("", { url: "https://registry.example.com/" })).toBe(
      "registry=https://registry.example.com/\n",
    )
  })

  test("preserves unrelated settings and comments while replacing old registry auth", () => {
    const before = [
      "# keep this comment",
      "strict-peer-dependencies=false",
      "registry=https://old.example.com/",
      authLine("old.example.com", "old", "pw"),
      "//other.example.com/:_authToken=keep-me",
      "",
    ].join("\n")
    const after = setRegistryConfig(before, {
      url: "https://registry.example.com/",
      auth: { username: "new", password: "pw2" },
    })

    expect(after).toBe(
      [
        "# keep this comment",
        "strict-peer-dependencies=false",
        "//other.example.com/:_authToken=keep-me",
        "registry=https://registry.example.com/",
        authLine("registry.example.com", "new", "pw2"),
        "",
      ].join("\n"),
    )
  })

  test("removes old registry auth when configuring without auth", () => {
    const before = `registry=https://old.example.com/\n${authLine("old.example.com", "old", "pw")}\n`
    expect(setRegistryConfig(before, { url: "https://registry.example.com/" })).toBe(
      "registry=https://registry.example.com/\n",
    )
  })

  test("rejects credentials that would break the generated config", () => {
    expect(() =>
      setRegistryConfig("", { url: "https://registry.example.com/", auth: { username: "a:b", password: "p" } }),
    ).toThrow()
    expect(() =>
      setRegistryConfig("", { url: "https://registry.example.com/", auth: { username: "a", password: "p\nq" } }),
    ).toThrow()
    expect(() =>
      setRegistryConfig("", { url: "https://registry.example.com/", auth: { username: "a", password: "" } }),
    ).toThrow()
  })
})

describe("removeRegistryConfig", () => {
  test("removes only the registry and its auth lines", () => {
    const before = [
      "strict-peer-dependencies=false",
      "registry=https://registry.example.com/",
      authLine("registry.example.com", "alice", "pw"),
      "//other.example.com/:_authToken=keep-me",
      "",
    ].join("\n")

    expect(removeRegistryConfig(before)).toBe(
      ["strict-peer-dependencies=false", "//other.example.com/:_authToken=keep-me", ""].join("\n"),
    )
  })

  test("returns empty content when nothing else remains", () => {
    const before = setRegistryConfig("", {
      url: "https://registry.example.com/",
      auth: { username: "alice", password: "pw" },
    })

    expect(removeRegistryConfig(before)).toBe("")
  })
})

describe("describeRegistryConfig", () => {
  test("reports the registry and whether auth is configured without exposing credentials", () => {
    const configured = setRegistryConfig("", {
      url: "https://registry.example.com/",
      auth: { username: "alice", password: "s3cret" },
    })

    expect(describeRegistryConfig(configured)).toEqual({
      registry: "https://registry.example.com/",
      auth: true,
    })
    expect(describeRegistryConfig("registry=https://registry.example.com/\n")).toEqual({
      registry: "https://registry.example.com/",
      auth: false,
    })
    expect(describeRegistryConfig("")).toEqual({ auth: false })
  })
})

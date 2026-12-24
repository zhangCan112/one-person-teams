import { describe, expect, test } from "bun:test"
import {
  compareStable,
  maxStable,
  normalizeStableTag,
  resolveLatestStable,
  stableTagFromNpm,
  stableTagsInAtom,
  stableTagsInReleasesPage,
} from "../.agents/skills/upstream-review/scripts/upstream-scope"

describe("upstream stable version parsing", () => {
  test("only mainline vX.Y.Z tags count; prereleases and cli-rs are rejected", () => {
    expect(normalizeStableTag("2.6.7")).toBe("v2.6.7")
    expect(normalizeStableTag("v2.6.7")).toBe("v2.6.7")
    expect(normalizeStableTag("cli-rs-v0.1.0-preview.8")).toBeUndefined()
    expect(normalizeStableTag("v2.7.0-dev.1")).toBeUndefined()
    expect(compareStable("v2.6.7", "v2.6.6")).toBeGreaterThan(0)
    expect(maxStable(["v2.5.1", "cli-rs-v0.1.0-preview.8", "v2.6.7", "v2.6.6"])).toBe("v2.6.7")
  })

  test("release page, atom and npm parsing keep the mainline release", () => {
    const html = `
      <a href="/anomalyco/opencode/releases/tag/cli-rs-v0.1.0-preview.8">preview</a>
      <a href="/anomalyco/opencode/releases/tag/v2.6.7">latest</a>
      <a href="/anomalyco/opencode/releases/tag/v2.6.6">older</a>`
    expect(maxStable(stableTagsInReleasesPage(html))).toBe("v2.6.7")

    const atom = `
      <entry><link href="https://github.com/anomalyco/opencode/releases/tag/cli-rs-v0.1.0-preview.8"/><title>opencode-native</title></entry>
      <entry><link href="https://github.com/anomalyco/opencode/releases/tag/v2.6.7"/><title>v2.6.7</title></entry>
      <entry><title>v2.6.6</title></entry>`
    expect(maxStable(stableTagsInAtom(atom))).toBe("v2.6.7")

    expect(stableTagFromNpm(JSON.stringify({ "dist-tags": { latest: "2.6.7" } }))).toBe("v2.6.7")
    expect(stableTagFromNpm(JSON.stringify({ "dist-tags": { latest: "2.7.0-dev.1" } }))).toBeUndefined()
  })

  test("fallbacks fill gaps and npm cross-checks the highest mainline version", async () => {
    const bodies: Record<string, string> = {
      "https://github.com/anomalyco/opencode/releases": "<html>no release tags here</html>",
      "https://github.com/anomalyco/opencode/releases.atom": `<entry><title>v2.6.6</title></entry>`,
      "https://registry.npmjs.org/@opencode/schema": JSON.stringify({ "dist-tags": { latest: "2.6.7" } }),
    }
    const latest = await resolveLatestStable(async (url) => bodies[url] ?? "")
    expect(latest.tag).toBe("v2.6.7")
    expect(latest.seen.map((entry) => entry.source)).toEqual(["atom", "npm"])
  })
})

# AGENTS.md

## Search Before Building

Before building anything unfamiliar, search for an existing solution. Solutions fall into three layers by source; the lower the layer, the more it is worth pursuing:

1. **Tried and true** — use it.
2. **New and popular** — use it once scrutinized.
3. **First principles** — prize above all: a solution re-derived from the problem itself outranks anything found in the two layers above.

## The reuse ladder

Before writing new code, check each rung in order and stop at the first one that holds:

1. A helper, util, or pattern **already in this repo**. Re-implementing what's a few files over is the most common slop.
2. The **standard library**.
3. A **native platform feature**: CSS over JS, DB constraint over app code, `<input type="date">` over a picker lib.
4. An **already-installed dependency**. When a few lines cover it, write those lines; add a new dependency only for what they genuinely cannot cover.

Every rung checked and ruled out is what admits the next one. What remains after the fourth rung, build complete.

## Search upstream first

The largest place to search is upstream OpenCode (<https://github.com/anomalyco/opencode>): most of `apps/` was copied from it. Before building in a copied directory, search how upstream solves it, in the pinned commit first and then its current `dev` branch for fixes and features added since. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) maps each local directory to its upstream path. Carry an upstream solution over by re-doing it here, in the local conventions; see ADR 0001 for why code is never merged.

## Project context

- Naming and UI copy follow [GLOSSARY.md](GLOSSARY.md): for each term, use its canonical name and none of its _Avoid_ list.
- When a change touches the boundary with official OpenCode, read [ADR 0001](docs/adr/0001-hard-fork-web-ui-public-api-only.md) first.

# AGENTS.md

## Boundary

`apps/` is a hard fork of official OpenCode's Web UI. Reach official OpenCode only through its public HTTP API and public plugin SDK, and never merge or paste upstream code: redo an upstream solution here, in local conventions. Read [ADR 0001](docs/adr/0001-hard-fork-web-ui-public-api-only.md) before a change that touches that boundary.

## Done

Before you finish, `bun run typecheck` and `bun run test` pass in every package you touched, and so does `bun run lint` from the repository root. The lint rules carry the code conventions; their messages say what to do instead.

## Safety

Never restart or stop the official OpenCode managed service (`opencode service …`) or a dev server that is already running. Other sessions depend on it.

## Naming

UI copy and docs use the canonical name of each [GLOSSARY.md](GLOSSARY.md) term and none of its _Avoid_ list.

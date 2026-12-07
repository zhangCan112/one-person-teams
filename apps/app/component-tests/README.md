# Plugin host component tests (reference only)

`plugin-host.spec.ts`, `plugin-host.fixture.tsx` and `plugin-graph.spec.ts` are kept from upstream as the written
contract of the window's plugin host: they boot the built-ins with each one disabled in turn and drive the host
through reloads, late stores and Ipcs that go away.

They do not run here. They were Playwright component tests built on upstream's `packages/lab`, which was not
copied, so they import `../../lab/playwright/test`, are left out of `tsconfig.json`, and are not type-checked.
Read them when changing `src/runtime/plugin/`; port them to a runner before relying on them.

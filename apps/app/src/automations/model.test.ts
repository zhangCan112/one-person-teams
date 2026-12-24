import { expect, mock, test } from "bun:test"
import type { AutomationInfo } from "@opencode/client/promise"
import { createRoot } from "solid-js"
import { initialDraft, type EditDraft, type EditableEntry } from "./edit"
import { transitionEditSave, type EditSaveState } from "./edit-machine"
import type { AutomationEntry } from "./source"

const invalidations: unknown[] = []

mock.module("@/runtime/i18n/language", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

mock.module("@/shell/state/layout", () => ({
  useLayout: () => ({ home: { selection: () => ({}) } }),
}))

mock.module("@/shell/tabs/tabs", () => ({
  useTabs: () => ({
    lastTarget: () => undefined,
    store: [],
    addSessionTab: () => ({}),
    rememberSessionRoute() {},
    select() {},
  }),
}))

mock.module("@/shell/notifications/toast", () => ({
  showToast: () => {},
}))

mock.module("./source", () => ({
  useAutomationSource: () => ({
    entries: () => [],
    enabled: () => [],
    loading: () => false,
    failed: () => false,
  }),
}))

mock.module("@tanstack/solid-query", () => ({
  useMutation: () => ({ isPending: false, variables: undefined, mutate: () => {} }),
  useQueryClient: () => ({
    invalidateQueries: async (filters: unknown) => {
      invalidations.push(filters)
    },
  }),
}))

const { createAutomationsController } = await import("./model")

const NOW = Date.parse("2026-12-10T17:00:00Z")

const row = (overrides: Partial<AutomationInfo> = {}) =>
  ({
    id: "aut_1",
    name: "Morning review",
    projectID: "prj_1",
    sessionID: "ses_1",
    directory: "/repo",
    trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
    tz: "Europe/Berlin",
    action: { type: "prompt", prompt: "Summarize open pull requests", to: { session: "ses_2" } },
    status: "active",
    runCount: 3,
    time: { created: 0, updated: 0 },
    ...overrides,
  }) as AutomationInfo

const scope = "scope_test"

function entry(
  update: (input: unknown) => Promise<AutomationInfo>,
  info = row(),
): EditableEntry<AutomationEntry> {
  const automation = {
    update,
    create: () => Promise.reject(new Error("update must not recreate the automation")),
    pause: () => Promise.reject(new Error("update must not pause the automation")),
    delete: () => Promise.reject(new Error("update must not delete the automation")),
  }

  return {
    server: "test",
    key: `test\0${info.id}`,
    directories: ["/repo"],
    row: info,
    ctx: {
      sdk: {
        scope,
        api: { experimental: { automation } },
      },
    },
  } as unknown as EditableEntry<AutomationEntry>
}

test("saves in place with only changed fields and refreshes the list", async () => {
  invalidations.length = 0
  const calls: unknown[] = []
  const info = row({
    expires: Date.parse("2026-12-11T17:00:00Z"),
    timeout: "10 minutes",
    state: { cursor: 2 },
  })
  const item = entry(async (input) => {
    calls.push(input)
    return info
  }, info)
  const initial: EditDraft = initialDraft(item.row, NOW)
  const draft: EditDraft = { ...initial, text: "Review the build" }

  await createRoot(async (dispose) => {
    try {
      const controller = createAutomationsController()
      await controller.saveEdit(item, draft, initial)

      expect(calls).toEqual([
        {
          automationID: "aut_1",
          action: { type: "prompt", prompt: "Review the build", to: { session: "ses_2" } },
        },
      ])
      expect(invalidations).toEqual([{ queryKey: [scope, "automations"], exact: true }])
    } finally {
      dispose()
    }
  })
})

test("keeps the server error and still refreshes the list when an update fails", async () => {
  invalidations.length = 0
  const error = Object.assign(new Error("Forbidden"), { _tag: "ForbiddenError" })
  const item = entry(async () => {
    throw error
  })
  const initial = initialDraft(item.row, NOW)
  const draft: EditDraft = { ...initial, cron: "0 8 * * 1-5" }

  await createRoot(async (dispose) => {
    try {
      const controller = createAutomationsController()
      await expect(controller.saveEdit(item, draft, initial)).rejects.toBe(error)
      expect(invalidations).toEqual([{ queryKey: [scope, "automations"], exact: true }])
    } finally {
      dispose()
    }
  })
})

test("a save that settles after the dialog timed out still refreshes the list", async () => {
  invalidations.length = 0
  let settle: ((info: AutomationInfo) => void) | undefined
  const info = row()
  const item = entry(
    () =>
      new Promise<AutomationInfo>((resolve) => {
        settle = resolve
      }),
    info,
  )
  const initial = initialDraft(item.row, NOW)
  const draft: EditDraft = { ...initial, text: "Review the build" }

  await createRoot(async (dispose) => {
    try {
      const controller = createAutomationsController()
      const saving = controller.saveEdit(item, draft, initial)
      const before: EditSaveState = { status: "saving", draft, attempt: 1 }
      const timedOut = transitionEditSave(before, { type: "save.timed-out", attempt: 1 })

      expect(timedOut.state).toEqual({ status: "editing", draft, attempt: 1 })
      expect(timedOut.effects).toEqual([{ type: "failed", error: undefined }])
      expect(invalidations).toEqual([])

      settle!(info)
      await saving
      expect(invalidations).toEqual([{ queryKey: [scope, "automations"], exact: true }])
      expect(transitionEditSave(timedOut.state, { type: "save.succeeded", attempt: 1 }).effects).toEqual([])
    } finally {
      dispose()
    }
  })
})

import { getFilename } from "@opencode/util/path"
import { displayName } from "@opt-harness/ui/project-avatar"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { createEffect, createMemo, startTransition } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { formatServerError, isSessionNotFoundError } from "@/runtime/server/errors"
import { sessionLabel } from "@/session/title"
import { showToast } from "@/shell/notifications/toast"
import { useLayout } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"
import type { AutomationInfo } from "@opencode/client/promise"
import { createInput, type EditDraft, type EditableEntry } from "./edit"
import { compareAutomations, triggerLabel } from "./format"
import { useAutomationSource, type AutomationEntry } from "./source"
import { checkTargetModel, targetModel } from "./target"

export function createAutomationsController() {
  const source = useAutomationSource()
  const tabs = useTabs()
  const layout = useLayout()
  const language = useLanguage()
  const cache = useQueryClient()

  const [state, set] = createStore<{
    query: string
    key?: string
    showDone: boolean
  }>({
    query: "",
    showDone: false,
  })

  const entries = createMemo(() =>
    source
      .entries()
      .map((item) => {
        const row = item.row

        // Sessions may move or be deleted. Neither the creator nor the recipient owns placement.
        const project = item.ctx.projects
          .list()
          .find(
            (project) =>
              project.id === row.projectID && (row.projectID !== "global" || project.worktree === row.directory),
          )

        const name = (id: string) => {
          const session = item.ctx.data.session.get(id)

          return session ? sessionLabel(session) : undefined
        }

        return {
          ...item,
          project,
          // An unknown project's ID is a hash; its folder name reads better.
          projectName: project ? displayName(project) : getFilename(row.directory) || row.directory,
          creator: row.sessionID && name(row.sessionID),
          recipient: row.action.type === "prompt" && row.action.to.session ? name(row.action.to.session) : undefined,
          trigger: triggerLabel(row, language),
        }
      })
      .toSorted((a, b) => compareAutomations(a.row, b.row)),
  )

  const filtered = createMemo(() => {
    const needle = state.query.trim().toLowerCase()

    return entries().filter(({ row, trigger, projectName, creator, recipient }) =>
      [
        row.name,
        row.id,
        trigger,
        projectName,
        row.directory,
        creator,
        recipient,
        row.trigger.type === "event" && row.trigger.server,
        row.action.type === "prompt" && row.action.prompt,
        row.action.type === "code" && row.action.code,
        row.action.type === "shell" && row.action.command,
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    )
  })

  const groups = createMemo(() =>
    statuses.flatMap((status) => {
      const items = filtered().filter((item) => item.row.status === status)

      return items.length ? [{ status, items }] : []
    }),
  )

  const multiProject = createMemo(() => new Set(entries().map((item) => item.projectName)).size > 1)

  const selected = createMemo(() => filtered().find((item) => item.key === state.key) ?? filtered()[0])
  // Pin even the default selection: pausing it may reorder the list, but must not move its inspector.
  createEffect(() => set("key", selected()?.key))
  createEffect(() => {
    const entry = selected()

    if (entry) {
      const directory = entry.row.directory

      void entry.ctx.data.location.command.sync({ directory }).catch(() => undefined)
      // The model catalog backs the target model's warning, so only folders with one to check load it.
      if (targetModel(entry.row)) void entry.ctx.data.location.model.sync({ directory }).catch(() => undefined)
    }
  })

  // The selected automation's target model, checked against the folder's model catalog: undefined when the target
  // names no model, or the catalog has not loaded yet.
  const modelIssue = createMemo(() => {
    const entry = selected()

    if (!entry) return

    return checkTargetModel(
      targetModel(entry.row),
      entry.ctx.data.location.model.list({ directory: entry.row.directory }),
    )
  })

  const draftTarget = createMemo(() => {
    const entry = selected()

    if (entry) {
      const directory = entry.row.directory

      if (entry.ctx.data.location.command.list({ directory })?.some((command) => command.name === "automation"))
        return { server: entry.server, directory }

      return
    }

    const preferred = layout.home.selection().server ?? tabs.lastTarget()?.server
    const target = source.enabled().find((entry) => entry.server === preferred) ?? source.enabled()[0]

    if (target) return { server: target.server, directory: target.directories[0]! }
  })

  const change = useMutation(() => ({
    mutationFn: async (input: { entry: AutomationEntry; operation: "pause" | "resume" | "run" | "delete" }) => {
      await input.entry.ctx.sdk.api.experimental.automation[input.operation]({
        automationID: input.entry.row.id,
      })
    },
    onSuccess: (_, { entry }) =>
      cache.invalidateQueries({
        queryKey: [entry.ctx.sdk.scope, "automations"],
        exact: true,
      }),
    onError: (error) => {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: formatServerError(error, language.t),
      })
    },
  }))

  // The HTTP API has no update call: an edit creates the automation again from the draft and deletes the old row.
  const replace = async (entry: EditableEntry<AutomationEntry>, draft: EditDraft) => {
    const row = entry.row
    const automation = entry.ctx.sdk.api.experimental.automation
    const input = createInput(draft, row, Date.now())
    const create = (withCreator: boolean) => automation.create(withCreator ? input : { ...input, sessionID: undefined })

    let created: AutomationInfo

    try {
      created = await create(true)
    } catch (error) {
      // The creating session may be gone; the automation itself can still be recreated in its folder.
      if (!row.sessionID || !isSessionNotFoundError(error, row.sessionID)) throw error
      created = await create(false)
    }

    try {
      // A paused automation stays paused, so recreating it never starts a schedule the user had stopped.
      if (row.status === "paused") {
        try {
          await automation.pause({ automationID: created.id })
        } catch (error) {
          await automation.delete({ automationID: created.id }).catch(() => undefined)
          throw error
        }
      }

      await automation.delete({ automationID: row.id })
    } finally {
      await cache.invalidateQueries({ queryKey: [entry.ctx.sdk.scope, "automations"], exact: true })
    }
  }

  return {
    ...source,
    entries,
    filtered,
    groups,
    multiProject,
    selected,
    draftTarget,
    modelIssue,
    language,
    state,
    toggleDone: () => set("showDone", (value) => !value),
    setQuery: (query: string) => set("query", query),
    select: (key: string) => set("key", key),
    // Project names only tell rows apart when they differ.
    context: (entry: { projectName: string }) => (multiProject() ? [entry.projectName] : []),
    busy: () => change.isPending,
    // Shown from the click, before the server reports the run it started.
    running: (entry: AutomationEntry) =>
      !!entry.row.running ||
      (change.isPending && change.variables?.operation === "run" && change.variables.entry.key === entry.key),
    update: (entry: AutomationEntry, operation: "pause" | "resume" | "run" | "delete") => {
      if (!change.isPending) change.mutate({ entry, operation })
    },
    saveEdit: (entry: EditableEntry<AutomationEntry>, draft: EditDraft) => replace(entry, draft),
    openSession(entry: AutomationEntry, sessionId: string) {
      const tab = tabs.addSessionTab({ server: entry.server, sessionId })
      tabs.rememberSessionRoute(tab, sessionId)
      void startTransition(() => tabs.select(tab))
    },
    openNewAutomation(prompt?: string) {
      const target = draftTarget()

      if (!target) return
      const prefix = "/automation "
      const placeholder = prompt ?? language.t("automations.placeholder")
      const text = placeholder.startsWith(prefix) ? placeholder : `${prefix}${placeholder}`
      const start = prefix.length
      const selection = text.length > start ? { start, end: text.length } : undefined
      void tabs.newDraft({ ...target, worktree: target.directory }, text, undefined, { selection })
    },
    fixInSession(entry: AutomationEntry) {
      const row = entry.row
      const output = row.lastOutput?.trim()
      const tail = output && output.length > MAX_FIX_OUTPUT ? output.slice(-MAX_FIX_OUTPUT) : output

      const prompt = tail
        ? language.t("automations.fixPromptWithError", {
            name: row.name,
            id: row.id,
            error: tail,
          })
        : language.t("automations.fixPrompt", { name: row.name, id: row.id })

      void tabs.newDraft(
        {
          server: entry.server,
          directory: row.directory,
          worktree: row.directory,
        },
        prompt,
      )
    },
  }
}

const MAX_FIX_OUTPUT = 2000

const statuses: AutomationInfo["status"][] = ["active", "paused", "done"]

export type AutomationItem = ReturnType<ReturnType<typeof createAutomationsController>["entries"]>[number]

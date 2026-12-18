// Draft-to-session handoff for Shadow clone mode. A new-session draft has no session yet, so its switch lives in the
// plugin's global store: per-draft choices plus which draft is next to submit on each server. A BuiltinPromptGate
// reads the next draft when the server has created the session and applies its choice before the first prompt.

export type ShadowCloneDraftState = {
  readonly drafts: Readonly<Record<string, boolean>>
  readonly next: Readonly<Record<string, string>>
}

export function draftChoiceKey(server: string, draftID: string): string {
  return `${server}\n${draftID}`
}

export function draftChoiceOf(state: ShadowCloneDraftState, server: string, draftID: string): boolean {
  return state.drafts[draftChoiceKey(server, draftID)] === true
}

export function nextDraftOf(
  state: ShadowCloneDraftState,
  server: string,
): { readonly draftKey: string; readonly enabled: boolean } | undefined {
  const draftKey = state.next[server]
  if (!draftKey) return undefined
  return { draftKey, enabled: state.drafts[draftKey] === true }
}

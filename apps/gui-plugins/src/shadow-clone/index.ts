import { Schema } from "effect"
import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Plugin, Store } from "@opencode/plugin/gui"
import en from "./i18n/en"
import fresh from "./icons/fresh.svg?raw"
import roundStart from "./icons/round-start.svg?raw"

export const ShadowCloneDraftState = Schema.Struct({
  drafts: Schema.Record(Schema.String, Schema.Boolean),
  next: Schema.Record(Schema.String, Schema.String),
})

const ShadowCloneExperimentalState = Schema.Struct({
  enabled: Schema.Boolean,
})

export default Plugin.define({
  icons: { fresh, roundStart },
  stores: {
    // New-session draft choices and the draft whose first prompt is next on each server; see draft.ts.
    draft: Store.global(ShadowCloneDraftState, { drafts: {}, next: {} }, "plugin.team-mode.draft"),
    // Experimental switch in Settings > Experimental; Shadow clone mode entry points are hidden until it is on.
    experimental: Store.global(ShadowCloneExperimentalState, { enabled: false }),
  },
  i18n: builtinCatalog({
    en,
    zh: () => import("./i18n/zh"),
    zht: () => import("./i18n/zht"),
  }),
})

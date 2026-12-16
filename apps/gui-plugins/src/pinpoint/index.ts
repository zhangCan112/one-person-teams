import { Schema } from "effect"
import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Plugin, Store } from "@opencode/plugin/gui"
import en from "./i18n/en"
import pinpoint from "./icons/pinpoint.svg?raw"

export const PinpointDiagramTarget = Schema.Struct({
  block: Schema.Number,
  line: Schema.optional(Schema.Number),
  id: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
})

export const PinpointSelection = Schema.Struct({
  id: Schema.String,
  quote: Schema.String,
  comment: Schema.String,
  diagram: Schema.optional(PinpointDiagramTarget),
})

export const PinpointChoiceAnswer = Schema.Struct({
  selected: Schema.Array(Schema.String),
  custom: Schema.String,
  customSelected: Schema.Boolean,
})

export const PinpointDraft = Schema.Struct({
  overall: Schema.String,
  points: Schema.Record(Schema.String, Schema.String),
  selections: Schema.optional(Schema.Record(Schema.String, Schema.Array(PinpointSelection))),
  answers: Schema.optional(Schema.Record(Schema.String, PinpointChoiceAnswer)),
  agreed: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  unannotated: Schema.Literals(["undecided", "agreed"]),
})

export const PinpointDrafts = Schema.Struct({
  reviews: Schema.Record(Schema.String, PinpointDraft),
})

export default Plugin.define({
  stores: {
    // Per-review drafts survive closing the tab and reloading the page; the server owns the pending form itself.
    drafts: Store.session(PinpointDrafts, { reviews: {} }),
  },
  icons: { pinpoint },
  i18n: builtinCatalog({ en, zh: () => import("./i18n/zh") }),
})

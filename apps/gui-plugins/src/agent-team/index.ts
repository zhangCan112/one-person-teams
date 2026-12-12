import { Schema } from "effect"
import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Plugin, Store } from "@opencode/plugin/gui"
import en from "./i18n/en"
import zh from "./i18n/zh"

export const ViewportPrefs = Schema.Struct({
  align: Schema.Literals(["top-left", "center"]),
  shareMode: Schema.Literals(["global", "nested"]),
})

export default Plugin.define({
  stores: {
    // Plain struct fields recover independently from `initial`, so older saved prefs lacking `shareMode` keep `align`.
    viewport: Store.global(ViewportPrefs, { align: "top-left", shareMode: "global" }),
  },
  i18n: builtinCatalog({
    en,
    zh,
    zht: () => import("./i18n/zht"),
  }),
})

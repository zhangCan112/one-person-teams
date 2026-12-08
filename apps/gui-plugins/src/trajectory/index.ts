import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Plugin } from "@opencode/plugin/gui"
import en from "./i18n/en"
import zh from "./i18n/zh"

export default Plugin.define({
  i18n: builtinCatalog({
    en,
    zh,
    zht: () => import("./i18n/zht"),
  }),
})

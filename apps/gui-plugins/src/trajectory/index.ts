import { builtinCatalog } from "@opencode/plugin/gui/builtin"
import { Plugin, Store } from "@opencode/plugin/gui"
import en from "./i18n/en"
import zh from "./i18n/zh"
import { INSPECTOR_DEFAULT, InspectorWidth } from "./layout"

export default Plugin.define({
  stores: {
    // 检查器的宽度：拖过分隔条之后一直沿用。
    inspector: Store.global(InspectorWidth, { width: INSPECTOR_DEFAULT }),
  },
  i18n: builtinCatalog({
    en,
    zh,
    zht: () => import("./i18n/zht"),
  }),
})

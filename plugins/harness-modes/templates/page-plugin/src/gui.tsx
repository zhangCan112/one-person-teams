// page-probe: a throwaway third-party plugin. It registers one side tab and one main page, each showing one line,
// to check that a plugin from the config can add pages to the One Person Teams window.
import { Panel, Plugin } from "@opencode/plugin/gui"

export default Plugin.define({
  i18n: {
    en: {
      "side.title": "Page probe",
      "side.body": "Side tab from a third-party plugin.",
      "main.title": "Probe page",
      "main.body": "Main page from a third-party plugin.",
    },
    zh: {
      "side.title": "页面探针",
      "side.body": "这是第三方插件注册的侧栏页签。",
      "main.title": "探针页面",
      "main.body": "这是第三方插件注册的整页页面。",
    },
    "zh-CN": {
      "side.title": "页面探针",
      "side.body": "这是第三方插件注册的侧栏页签。",
      "main.title": "探针页面",
      "main.body": "这是第三方插件注册的整页页面。",
    },
    "zh-TW": {
      "side.title": "頁面探針",
      "side.body": "這是第三方外掛程式註冊的側欄頁籤。",
      "main.title": "探針頁面",
      "main.body": "這是第三方外掛程式註冊的整頁頁面。",
    },
  },
  setup(ctx) {
    ctx.add(Panel, {
      id: "probe-side",
      region: "side",
      list: () => [
        {
          id: "side",
          get title() {
            return ctx.t("side.title")
          },
          pinned: true,
          closable: false,
        },
      ],
      render: () => <p class="p-4 text-[13px]">{ctx.t("side.body")}</p>,
    })

    ctx.add(Panel, {
      id: "probe-main",
      region: "main",
      list: () => [
        {
          id: "main",
          get title() {
            return ctx.t("main.title")
          },
          closable: false,
        },
      ],
      render: () => <p class="p-4 text-[13px]">{ctx.t("main.body")}</p>,
    })
  },
})

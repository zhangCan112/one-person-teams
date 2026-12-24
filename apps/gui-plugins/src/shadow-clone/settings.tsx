import { usePlugin } from "@opencode/plugin/gui"
import type definition from "./index"

/** The Experimental settings row that turns Shadow clone mode on in this window. */
export default function ShadowCloneExperimentalRow() {
  const ctx = usePlugin<typeof definition>()
  const experimental = ctx.stores.experimental

  return (
    <ctx.ui.SettingsRow
      id="settings-shadow-clone"
      title={ctx.t("settings.experimental.title")}
      description={ctx.t("settings.experimental.description")}
    >
      <ctx.ui.Switch
        label={ctx.t("settings.experimental.title")}
        hideLabel
        checked={experimental.value.enabled}
        onChange={(checked) =>
          experimental.update((draft) => {
            draft.enabled = checked
          })
        }
      />
    </ctx.ui.SettingsRow>
  )
}

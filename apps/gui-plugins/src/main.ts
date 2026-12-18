import { compose } from "@opencode/plugin/gui/host"
import context from "./context"
import btw from "./btw"
import debug from "./debug"
import terminal from "./terminal"
import file from "./file"
import review from "./review"
import details from "./details"
import updater from "./updater"
import microsoftOffice from "./microsoft-office"
import sources from "./sources"
import goal from "./goal"
import trajectory from "./trajectory"
import shadowClone from "./shadow-clone"

/**
 * Built-in plugins with their main entries, by id. Lists every built-in so their ids stay reserved.
 *
 * The Web UI has no main process, so no built-in declares a `mainEntry` here; the desktop halves of `debug` and
 * `updater`, and the desktop-only built-ins, are not part of this fork.
 */
export const builtins = compose({
  context,
  btw,
  debug,
  terminal,
  file,
  review,
  details,
  updater,
  "microsoft-office": microsoftOffice,
  sources,
  goal,
  trajectory,
  "shadow-clone": shadowClone,
})

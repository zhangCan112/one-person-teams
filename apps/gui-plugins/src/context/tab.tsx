import type { MountedSession } from "@opencode/plugin/gui"
import ContextUsageView from "./usage-view"

export default function SessionContextTab(props: { session: MountedSession }) {
  return <ContextUsageView session={() => props.session} />
}

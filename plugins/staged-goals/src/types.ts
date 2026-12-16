import type { Context, MountedSession, PluginIconName } from "@opencode/plugin/gui"
import type { Queue } from "./stages"
import type { DraftOptions, TransferDraft } from "./transfer"
import type { SessionView, StagesAction } from "./window-machine"

export type StageIcons = {
  readonly planning: PluginIconName
  readonly running: PluginIconName
  readonly stopped: PluginIconName
  readonly failed: PluginIconName
  readonly done: PluginIconName
  readonly arrowDown: PluginIconName
}

export type StagesContext = Context & {
  readonly icons: StageIcons
}

/** 驱动器暴露给胶囊与侧栏组件的操作接口。 */
export interface StagesController {
  readonly icons: StageIcons
  readonly queue: (session: MountedSession) => Queue | undefined
  readonly draft: (session: MountedSession) => TransferDraft | undefined
  readonly view: (session: MountedSession) => SessionView
  readonly busy: (session: MountedSession) => boolean
  readonly activeAction: (session: MountedSession) => StagesAction["type"] | undefined
  readonly run: (session: MountedSession, action: StagesAction) => Promise<boolean>
  readonly discard: (session: MountedSession, confirmFirst: boolean) => Promise<boolean>
  readonly options: (session: MountedSession, signal: AbortSignal) => Promise<DraftOptions>
  readonly openSession: (session: MountedSession, sessionID: string) => void
  readonly refresh: (session: MountedSession) => void
  readonly openPanel: (session: MountedSession) => void
}

import type { ComposerControls } from "./adapter"

/** 官方内置的模式。它们沿用标准的占位文字。 */
const STANDARD_PLACEHOLDER = new Set(["build", "plan"])

/** One Person Teams 自带模式的 i18n 键。两个自带模式按 id（`minimal`、`creator`）识别：id 就是托管服务报上来的 Agent 名。 */
const MODE_KEYS: Record<string, { label: ModeKey; description: ModeKey }> = {
  minimal: { label: "mode.minimal.label", description: "mode.minimal.description" },
  creator: { label: "mode.creator.label", description: "mode.creator.description" },
}

type ModeKey = "mode.minimal.label" | "mode.minimal.description" | "mode.creator.label" | "mode.creator.description"

/** language.t 用到的子集：只取自带模式的这几个键。 */
export type Translate = (key: ModeKey) => string | undefined

/**
 * 当前选中模式的显示名：One Person Teams 自带的模式用本地化文案，其余（官方的 build、plan、用户自定义的
 * 模式）原样返回 Agent ID，服务端仍按 `id: name` 收到确切的 ID。
 */
export function modeLabel(name: string, t: Translate): string {
  const keys = MODE_KEYS[name]

  return keys ? (t(keys.label) ?? name) : name
}

/**
 * 当前选中的模式自带的说明：界面在输入框空着时用它代替默认的占位文字。
 *
 * One Person Teams 自带的模式用本地化文案；其余模式是托管服务给的 Agent，说明就是它的描述。只对带描述的
 * 非官方模式生效，所以官方的 build、plan 看起来和原来一样，用户自己定义的模式写了描述也会显示。
 */
export function agentDescription(agents: ComposerControls["agents"], t: Translate): string | undefined {
  const agent = agents.available.find((item) => item.name === agents.current)
  const keys = agent ? MODE_KEYS[agent.name] : undefined

  if (keys) return t(keys.description)
  if (!agent?.description || STANDARD_PLACEHOLDER.has(agent.name)) return undefined
  return agent.description
}

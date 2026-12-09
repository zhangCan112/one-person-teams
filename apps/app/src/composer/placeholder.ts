import type { ComposerControls } from "./adapter"

/** 官方内置的模式。它们沿用标准的占位文字。 */
const STANDARD_PLACEHOLDER = new Set(["build", "plan"])

/**
 * 当前选中的模式自带的说明：界面在输入框空着时用它代替默认的占位文字。
 *
 * 模式是托管服务给的 Agent，说明就是它的描述。只对带描述的非官方模式生效，所以官方的 build、plan 看起来和原来一样，
 * 用户自己定义的模式写了描述也会显示。
 */
export function agentDescription(agents: ComposerControls["agents"]): string | undefined {
  const agent = agents.available.find((item) => item.name === agents.current)

  if (!agent?.description || STANDARD_PLACEHOLDER.has(agent.name)) return undefined
  return agent.description
}

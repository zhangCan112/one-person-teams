/**
 * 洞察页加载骨架的驻留状态机。骨架的展示不再直接跟着核心数据的 pending 走：页面一次加载只有
 * ~170ms，数据一到就立刻换掉骨架会像一闪而过的故障，而不是「先到达」的占位。所以骨架一旦
 * 出现至少驻留 SKELETON_MIN_HOLD_MS；数据早到就等驻留结束，驻留先过就立刻进入渐出，渐出
 * SKELETON_FADE_OUT_MS 后由驱动换真内容（整页一次性替换）。换服务器让骨架重新开始一轮驻留。
 * 相位只有用户观察得到的三种；held/settled 是字段不是新相位。
 */

/** 骨架出现后的最短驻留：低于这个时长的占位看起来像闪烁，≥300ms 才读得出「先到达」。 */
export const SKELETON_MIN_HOLD_MS = 300

/** 渐出时长，与 insights.css 的 `ins-skeleton-out` 同值；驱动在它结束时换真内容。 */
export const SKELETON_FADE_OUT_MS = 180

export type SkeletonState =
  | { readonly phase: "hidden" }
  /** 骨架在场上。held = 最短驻留已过；settled = 核心数据已到，等驻留结束就渐出。 */
  | { readonly phase: "shown"; readonly held: boolean; readonly settled: boolean }
  /** 数据与驻留都齐了：骨架正在渐出，渐出定时器一响就换真内容。 */
  | { readonly phase: "leaving" }

export type SkeletonEvent =
  /** 核心数据的读取进入 pending（首取、换服务器、重试）。 */
  | { readonly type: "loading" }
  /** 核心数据离开 pending（成功、失败都算：失败照旧走错误条，骨架同样要退场）。 */
  | { readonly type: "data" }
  | { readonly type: "hold.expired" }
  | { readonly type: "fade.done" }

export type SkeletonEffect =
  /** 起一个一次性定时器，到点派发对应事件；驱动侧同时只持有一个，起新的先清旧的。 */
  | { readonly type: "hold"; readonly delayMs: number }
  | { readonly type: "fade"; readonly delayMs: number }

export type SkeletonTransition = { readonly state: SkeletonState; readonly effects: readonly SkeletonEffect[] }

/** UI 的纯视图：内容分支看 skeleton，骨架分支看 leaving（渐出时给骨架根元素设 data-leaving）。 */
export type SkeletonView = { readonly skeleton: boolean; readonly leaving: boolean }

const NONE: readonly SkeletonEffect[] = []

export function createSkeletonState(): SkeletonState {
  return { phase: "hidden" }
}

export function transitionSkeleton(state: SkeletonState, event: SkeletonEvent): SkeletonTransition {
  if (event.type === "loading") {
    // 换服务器落在渐出中途也折回 shown：新一轮驻留从零开始，别把上一轮的进度带过去。
    if (state.phase !== "shown")
      return {
        state: { phase: "shown", held: false, settled: false },
        effects: [{ type: "hold", delayMs: SKELETON_MIN_HOLD_MS }],
      }

    // shown 里再来 loading 是同一轮加载（换服务器时上一台还在 pending），驻留不重置。
    return { state, effects: NONE }
  }

  if (event.type === "data") {
    if (state.phase === "shown") {
      if (state.held)
        return { state: { phase: "leaving" }, effects: [{ type: "fade", delayMs: SKELETON_FADE_OUT_MS }] }

      if (state.settled) return { state, effects: NONE }

      return { state: { phase: "shown", held: state.held, settled: true }, effects: NONE }
    }

    // hidden：内容本来就在（缓存命中、重读不 pending）；leaving：渐出已定，重复的 data 不动。
    return { state, effects: NONE }
  }

  if (event.type === "hold.expired") {
    if (state.phase === "shown") {
      if (state.settled)
        return { state: { phase: "leaving" }, effects: [{ type: "fade", delayMs: SKELETON_FADE_OUT_MS }] }

      if (state.held) return { state, effects: NONE }

      return { state: { phase: "shown", held: true, settled: false }, effects: NONE }
    }

    return { state, effects: NONE }
  }

  if (state.phase === "leaving") return { state: { phase: "hidden" }, effects: NONE }

  return { state, effects: NONE }
}

export function selectSkeletonView(state: SkeletonState): SkeletonView {
  return { skeleton: state.phase !== "hidden", leaving: state.phase === "leaving" }
}

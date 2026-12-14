// 待开始阶段编辑器的细粒度草稿模型：基于 `solid-js/store` 的 `createStore` + `produce`。
//
// 为什么不用 `createSignal<DraftStage[]>` + 不可变替换对象：
// Solid 的 `<For>` 按数组元素的对象引用追踪行；每敲一个字都返回 `{ ...item, text: value }` 会让 `<For>`
// 销毁并重建整行 `<textarea>`，导致每输一个字符就丢焦点、中文输入法组合被截断。用 `createStore` 原地改
// `items[i].text` 后，条目引用保持不变，`<textarea>` DOM 节点不会重建。
import { createStore, produce } from "solid-js/store"
import { MAX_OBJECTIVE, MAX_STAGES, type Stage } from "./stages"
import type { PendingDraft } from "./window-machine"

export type DraftStage = {
  readonly key: number
  readonly id?: string
  text: string
}

export function createDraftEditor() {
  const [state, setState] = createStore<{ items: DraftStage[] }>({ items: [] })
  let nextKey = 0

  /** 从当前的待开始阶段载入草稿；如果当前为空且未达上限，默认预置一条空项，返回首条的 key 供聚焦。 */
  const load = (pending: readonly Pick<Stage, "id" | "objective">[], keptCount: number): number | undefined => {
    const existing: DraftStage[] = pending.map((stage) => ({
      key: ++nextKey,
      id: stage.id,
      text: stage.objective,
    }))

    if (existing.length === 0 && keptCount < MAX_STAGES) {
      existing.push({ key: ++nextKey, text: "" })
    }

    setState("items", existing)
    return existing[0]?.key
  }

  /** 清空草稿。 */
  const clear = () => {
    setState("items", [])
  }

  /** 追加一条空阶段，返回它的 key；已达上限时返回 undefined。 */
  const add = (keptCount: number): number | undefined => {
    if (keptCount + state.items.length >= MAX_STAGES) return undefined

    const key = ++nextKey

    setState(
      "items",
      produce((items) => {
        items.push({ key, text: "" })
      }),
    )
    return key
  }

  /** 原地更新某一条的文字：只通知该条的 `.text` 订阅者，条目引用不变。 */
  const setText = (key: number, value: string) => {
    const index = state.items.findIndex((item) => item.key === key)

    if (index !== -1) setState("items", index, "text", value)
  }

  /** 上下移动条目，保持原对象引用。 */
  const move = (index: number, delta: -1 | 1) => {
    setState(
      "items",
      produce((items) => {
        const target = index + delta

        if (target < 0 || target >= items.length) return

        const current = items[index]
        const swapped = items[target]

        if (!current || !swapped) return

        items[index] = swapped
        items[target] = current
      }),
    )
  }

  /** 删除指定 key 的条目，其余条目引用不变。 */
  const remove = (key: number) => {
    setState(
      "items",
      produce((items) => {
        const index = items.findIndex((item) => item.key === key)

        if (index !== -1) items.splice(index, 1)
      }),
    )
  }

  /** 是否存在非法项（总阶段超上限、空文字、超字数上限）。 */
  const invalid = (keptCount: number): boolean => {
    if (keptCount + state.items.length > MAX_STAGES) return true

    return state.items.some((item) => {
      const size = item.text.trim().length

      return size === 0 || size > MAX_OBJECTIVE
    })
  }

  /** 导出交给 `Stages.update` 的待开始阶段数组。 */
  const toPending = (): PendingDraft[] =>
    state.items.map((item) => ({ id: item.id, objective: item.text.trim() }))

  return {
    get items(): readonly DraftStage[] {
      return state.items
    },
    load,
    clear,
    add,
    setText,
    move,
    remove,
    invalid,
    toPending,
  }
}

// 按钮把空格和回车当作点击，而且点击之后焦点还留在按钮上。切换输入法的组合键——Windows 中文输入法的
// Ctrl+Space、全半角的 Shift+Space——因此会落到刚点过的按钮上，变成「又点了一次」。带修饰键的空格和回车
// 不当作点击。

export type ActivationKey = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">

/** 这次按键是不是「带修饰键的空格或回车」（含输入法拦截时 `key: "Process", code: "Space"` 的情况）。 */
export function isModifiedActivation(event: ActivationKey): boolean {
  const isSpace = event.key === " " || event.code === "Space"
  const isEnter = event.key === "Enter"

  if (!isSpace && !isEnter) return false

  return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
}

/**
 * 挂在容器上的键盘守卫（`keydown` 和 `keyup` 都挂）：事件来自其内的按钮、且是带修饰键的空格或回车时取消默认行为。
 * 浏览器在 keyup 时才为空格派发点击，在 keydown 时为回车派发，所以两次都要拦。输入框里的按键原样放行。
 */
export function guardActivation(event: KeyboardEvent) {
  const target = event.target

  if (!(target instanceof Element) || !target.closest("button")) return
  if (isModifiedActivation(event)) event.preventDefault()
}

import { describe, expect, test } from "bun:test"
import { isModifiedActivation, type ActivationKey } from "./keyboard"

const press = (init: Partial<ActivationKey>): ActivationKey => ({
  key: " ",
  code: "Space",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
})

describe("按钮的激活键守卫", () => {
  test("切换输入法的组合键不算点击：Ctrl+Space（中英文）、Shift+Space（全半角）、Cmd/Alt+Space", () => {
    expect(isModifiedActivation(press({ ctrlKey: true }))).toBe(true)
    expect(isModifiedActivation(press({ shiftKey: true }))).toBe(true)
    expect(isModifiedActivation(press({ metaKey: true }))).toBe(true)
    expect(isModifiedActivation(press({ altKey: true }))).toBe(true)
  })

  test("输入法拦截成 Process 但物理键是 Space 时同样拦住", () => {
    expect(isModifiedActivation(press({ key: "Process", code: "Space", ctrlKey: true }))).toBe(true)
  })

  test("带修饰键的回车同样不算点击", () => {
    expect(isModifiedActivation(press({ key: "Enter", code: "Enter", ctrlKey: true }))).toBe(true)
  })

  test("不带修饰键的空格和回车照常点击按钮", () => {
    expect(isModifiedActivation(press({}))).toBe(false)
    expect(isModifiedActivation(press({ key: "Enter", code: "Enter" }))).toBe(false)
  })

  test("其他键原样放行", () => {
    expect(isModifiedActivation(press({ key: "Process", code: "KeyA", ctrlKey: true }))).toBe(false)
    expect(isModifiedActivation(press({ key: "a", code: "KeyA", ctrlKey: true }))).toBe(false)
    expect(isModifiedActivation(press({ key: "Shift", code: "ShiftLeft", shiftKey: true }))).toBe(false)
  })
})

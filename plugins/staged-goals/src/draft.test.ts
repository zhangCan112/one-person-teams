import { describe, expect, test } from "bun:test"
import { createRoot, mapArray } from "solid-js"
import { createDraftEditor } from "./draft"
import { MAX_OBJECTIVE, MAX_STAGES } from "./stages"

describe("待开始阶段草稿编辑器", () => {
  test("连续输入多个字符不会重建 <For> 对应的行对象（防止输入框失焦与截断）", () => {
    createRoot((dispose) => {
      const editor = createDraftEditor()
      const key = editor.add(1)

      expect(key).toBeDefined()

      let mountCount = 0
      // `<For>` 底层就是 `mapArray`：行被重建时回调会再次执行。
      const rows = mapArray(
        () => editor.items,
        (item) => {
          mountCount += 1
          return item
        },
      )

      expect(rows()).toHaveLength(1)
      expect(mountCount).toBe(1)

      const firstRef = rows()[0]

      // 模拟连续输入多个字符与中文
      for (const value of ["a", "ab", "abc", "完成", "完成接口联调"]) {
        editor.setText(key!, value)
        expect(rows()[0]).toBe(firstRef)
        expect(rows()[0]?.text).toBe(value)
      }

      // 整段连续输入过程中行回调只执行过最初那 1 次
      expect(mountCount).toBe(1)

      dispose()
    })
  })

  test("追加和删除阶段时，未受影响的行引用保持不变", () => {
    createRoot((dispose) => {
      const editor = createDraftEditor()
      const k1 = editor.add(1)!
      const k2 = editor.add(1)!
      let mounts = 0

      const rows = mapArray(
        () => editor.items,
        (item) => {
          mounts += 1
          return item
        },
      )

      expect(rows()).toHaveLength(2)
      expect(mounts).toBe(2)

      const ref1 = rows()[0]
      const k3 = editor.add(1)!

      expect(rows()).toHaveLength(3)
      expect(mounts).toBe(3)
      expect(rows()[0]).toBe(ref1)

      editor.setText(k1, "第一段")
      editor.setText(k2, "第二段")
      editor.setText(k3, "第三段")
      editor.move(2, -1)

      expect(editor.toPending().map((item) => item.objective)).toEqual(["第一段", "第三段", "第二段"])

      editor.remove(k2)
      expect(rows()).toHaveLength(2)
      expect(rows()[0]).toBe(ref1)
      expect(mounts).toBe(3)

      dispose()
    })
  })

  test("载入空待开始阶段时自动预置一条空项，并校验空值、字数上限与阶段数上限", () => {
    createRoot((dispose) => {
      const editor = createDraftEditor()
      const firstKey = editor.load([], 2)

      expect(firstKey).toBeDefined()
      expect(editor.items).toHaveLength(1)
      expect(editor.invalid(2)).toBe(true)

      editor.setText(firstKey!, "  补齐单测  ")
      expect(editor.invalid(2)).toBe(false)
      expect(editor.toPending()).toEqual([{ id: undefined, objective: "补齐单测" }])

      editor.setText(firstKey!, "x".repeat(MAX_OBJECTIVE + 1))
      expect(editor.invalid(2)).toBe(true)

      editor.setText(firstKey!, "合法文字")
      expect(editor.invalid(MAX_STAGES)).toBe(true)
      expect(editor.add(MAX_STAGES - 1)).toBeUndefined()

      dispose()
    })
  })
})

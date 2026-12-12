import { describe, expect, test } from "bun:test"
import { DESKTOP_NATIVE_LOCALES } from "./desktop-native"
import { detectDefaultLocale, localizedListParts, richTemplateParts } from "./language"

describe("rich translations", () => {
  test("lets the translated phrase position a rich slot", () => {
    const names = { type: "names" }
    expect(richTemplateParts("Written by {{names}}", { names })).toEqual(["Written by ", names])
    expect(richTemplateParts("{{names}} tarafından yazıldı", { names })).toEqual([names, " tarafından yazıldı"])
  })

  test("keeps list elements intact while localizing punctuation", () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }]
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the check is that no element was stringified
    expect(localizedListParts("en", items).filter((part) => typeof part !== "string")).toEqual(items)
  })
})

describe("dictionaries", () => {
  test("are flat string maps in every locale", async () => {
    const modules = await Promise.all(
      DESKTOP_NATIVE_LOCALES.flatMap((locale) => [
        import(`./${locale}`),
        import(`../../../../ui/src/i18n/${locale}`),
      ]),
    )

    const nested = modules.flatMap((module) =>
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the check is that no value is nested
      Object.entries<unknown>(module.dict).filter(([, value]) => typeof value !== "string"),
    )

    expect(nested).toEqual([])
  })
})

describe("default locale detection", () => {
  test("keeps Simplified Chinese and defaults every other browser language to English", () => {
    expect(detectDefaultLocale(["zh-CN"])).toBe("zh")
    expect(detectDefaultLocale(["zh-Hans"])).toBe("zh")
    expect(detectDefaultLocale(["en-US"])).toBe("en")
    expect(detectDefaultLocale(["de-DE"])).toBe("en")
    expect(detectDefaultLocale(["fr-FR"])).toBe("en")
    expect(detectDefaultLocale(["ja-JP"])).toBe("en")
    expect(detectDefaultLocale(["zh-TW"])).toBe("en")
  })
})

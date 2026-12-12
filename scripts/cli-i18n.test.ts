import { describe, expect, test } from "bun:test"
import { cliLocale, detectCliLocale, t } from "./cli-i18n.ts"

describe("detectCliLocale", () => {
  test("ONE_PERSON_TEAMS_LANG decides before anything else", () => {
    expect(detectCliLocale({ ONE_PERSON_TEAMS_LANG: "zh", LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" })).toBe("zh")
    expect(detectCliLocale({ ONE_PERSON_TEAMS_LANG: "en", LC_ALL: "zh_CN.UTF-8", LANG: "zh_CN.UTF-8" })).toBe("en")
    expect(detectCliLocale({ ONE_PERSON_TEAMS_LANG: "zh-Hans", LANG: "en" })).toBe("zh")
    expect(detectCliLocale({ ONE_PERSON_TEAMS_LANG: "en-US", LANG: "zh" })).toBe("en")
  })
  test("LC_ALL comes before LC_MESSAGES, and LANG is last", () => {
    expect(detectCliLocale({ LC_ALL: "zh_CN.UTF-8", LC_MESSAGES: "en", LANG: "en" })).toBe("zh")
    expect(detectCliLocale({ LC_MESSAGES: "zh_CN", LANG: "en" })).toBe("zh")
    expect(detectCliLocale({ LANG: "en_US.UTF-8" })).toBe("en")
    expect(detectCliLocale({ LANG: "zh_CN.UTF-8" })).toBe("zh")
  })
  test("an empty value falls through to the next variable", () => {
    expect(detectCliLocale({ ONE_PERSON_TEAMS_LANG: "  ", LC_ALL: "zh_CN.UTF-8" })).toBe("zh")
    expect(detectCliLocale({ ONE_PERSON_TEAMS_LANG: "", LC_ALL: "en_US.UTF-8" })).toBe("en")
  })
  test("simplified Chinese counts as zh in the POSIX spellings too", () => {
    for (const value of ["zh", "zh-CN", "zh_CN.UTF-8", "zh-SG", "zh-Hans", "zh-Hans-CN"]) {
      expect(detectCliLocale({ LANG: value })).toBe("zh")
    }
  })
  test("traditional Chinese and every other locale stay en", () => {
    for (const value of ["zh-TW", "zh_TW.UTF-8", "zh-HK", "zh-Hant", "en", "en-US", "fr-FR", "de", "ja", "C", "POSIX", "C.UTF-8", "not-a-locale"]) {
      expect(detectCliLocale({ LANG: value })).toBe("en")
    }
  })
  test("with no variable set, the process locale decides", () => {
    expect(detectCliLocale({}, "zh-Hans")).toBe("zh")
    expect(detectCliLocale({}, "de-DE")).toBe("en")
  })
})

describe("t", () => {
  test("an explicit locale picks that one", () => {
    expect(t("已装上", "Installed", "zh")).toBe("已装上")
    expect(t("已装上", "Installed", "en")).toBe("Installed")
  })
  test("without one, the live environment picks", () => {
    const previous = process.env.ONE_PERSON_TEAMS_LANG
    try {
      process.env.ONE_PERSON_TEAMS_LANG = "zh"
      expect(t("装好了", "Installed")).toBe("装好了")
      expect(cliLocale()).toBe("zh")
      process.env.ONE_PERSON_TEAMS_LANG = "en"
      expect(t("装好了", "Installed")).toBe("Installed")
      expect(cliLocale()).toBe("en")
    } finally {
      if (previous === undefined) delete process.env.ONE_PERSON_TEAMS_LANG
      else process.env.ONE_PERSON_TEAMS_LANG = previous
    }
  })
})

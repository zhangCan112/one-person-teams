// 终端输出的语言：启动脚本（host、dev、build、插件同步）按这里选出的语言打中文或英文提示。
// 探测顺序是 ONE_PERSON_TEAMS_LANG、LC_ALL、LC_MESSAGES、LANG，取第一个非空的；都没设时看进程自己的区域设置。
// 只有简体中文算中文：zh、zh-CN、zh_SG.UTF-8、zh-Hans 都算；繁体（zh-TW、zh-HK、zh-Hant）和其余语言一律英文。

export type CliLocale = "en" | "zh"

const VARIABLES = ["ONE_PERSON_TEAMS_LANG", "LC_ALL", "LC_MESSAGES", "LANG"] as const

/** 环境变量里的写法归一成 BCP-47 风格：`zh_CN.UTF-8` → `zh-CN`，`C.UTF-8` → `C`。 */
function normalized(value: string): string {
  return value.trim().replace(/_/g, "-").replace(/[.@].*$/, "")
}

/** 是不是简体中文。`maximize` 补全缺省的文种和地区：裸 `zh` 得到 `zh-Hans-CN`，`zh-TW`、`zh-HK` 得到 `zh-Hant-*`。 */
function simplified(tag: string): boolean {
  try {
    const locale = new Intl.Locale(tag).maximize()
    return locale.language === "zh" && locale.script !== "Hant"
  } catch {
    // `C`、空串、乱写的值解析不了；`POSIX` 解析得出但语言不是 zh。
    return false
  }
}

/** 按环境变量和进程区域设置选出终端语言。`intlLocale` 覆盖进程区域设置（测试时固定它，免得跟着机器走）。 */
export function detectCliLocale(env: Record<string, string | undefined> = process.env, intlLocale?: string): CliLocale {
  for (const name of VARIABLES) {
    const value = env[name]
    if (value?.trim()) return simplified(normalized(value)) ? "zh" : "en"
  }
  return simplified(normalized(intlLocale ?? Intl.DateTimeFormat().resolvedOptions().locale)) ? "zh" : "en"
}

/** 当前进程的终端语言。 */
export const cliLocale = (): CliLocale => detectCliLocale()

/** 挑一条终端文案：简体中文环境用 zh，其余用 en。 */
export function t(zh: string, en: string, locale: CliLocale = cliLocale()): string {
  return locale === "zh" ? zh : en
}

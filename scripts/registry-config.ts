// npm 与 Bun 共用的 `.npmrc` 编辑：只维护 registry 和该 registry 的 Basic 认证行，其余配置原样保留。

export type RegistryAuth = {
  readonly username: string
  readonly password: string
}

export type RegistryConfig = {
  readonly url: string
  readonly auth?: RegistryAuth
}

export type RegistrySummary = {
  readonly registry?: string
  readonly auth: boolean
}

/** 只接受标准的 http/https registry 根地址，并规范成带结尾斜杠的写法。 */
export function normalizeRegistryUrl(input: string) {
  const value = input.trim()

  if (!value) throw new Error("registry 地址不能为空")

  let url: URL

  try {
    url = new URL(value)
  } catch {
    throw new Error(`不是有效的 registry 地址：${input}`)
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("registry 地址必须使用 http 或 https")

  if (url.username || url.password) throw new Error("不要把用户名和密码写在地址里，配置时会提示输入")

  if (url.search || url.hash) throw new Error("registry 地址不能包含查询参数或锚点")

  if (!url.pathname.endsWith("/")) url.pathname += "/"

  return url
}

function validateCredentials(auth: RegistryAuth) {
  if (!auth.username) throw new Error("用户名不能为空")
  if (/[\r\n:]/.test(auth.username)) throw new Error("用户名不能包含冒号或换行")
  if (!auth.password) throw new Error("密码不能为空")
  if (/[\r\n]/.test(auth.password)) throw new Error("密码不能包含换行")
}

/** `.npmrc` 中该 registry 的认证键前缀，例如 `//host/repository/npm/`。 */
export function registryAuthPrefix(url: URL) {
  return `//${url.host}${url.pathname}`
}

function basicAuth(auth: RegistryAuth) {
  return Buffer.from(`${auth.username}:${auth.password}`, "utf8").toString("base64")
}

function parseRegistryValue(value: string) {
  try {
    return normalizeRegistryUrl(value)
  } catch {
    return undefined
  }
}

const REGISTRY_LINE = /^\s*registry\s*=\s*(.*?)\s*$/i
const AUTH_LINE = /^\s*(\/\/[^=\s]+?):(?:_auth|_authToken|username|_password)\s*=/i

function currentRegistryUrl(lines: readonly string[]) {
  let last: string | undefined

  for (const line of lines) {
    const match = REGISTRY_LINE.exec(line)
    if (match) last = match[1]
  }

  return last === undefined ? undefined : parseRegistryValue(last)
}

function isAuthFor(line: string, prefix: string) {
  const match = AUTH_LINE.exec(line)

  return !!match && match[1].toLowerCase() === prefix.toLowerCase()
}

/** 写入 registry；有认证信息时同时写入该 registry 的 Basic 认证，替换旧 registry 的配置。 */
export function setRegistryConfig(content: string, config: RegistryConfig) {
  const url = normalizeRegistryUrl(config.url)
  if (config.auth) validateCredentials(config.auth)

  const lines = content ? content.split(/\r?\n/) : []
  const previous = currentRegistryUrl(lines)
  const prefix = registryAuthPrefix(url)
  const kept = lines.filter((line) => {
    if (REGISTRY_LINE.test(line)) return false
    if (previous && isAuthFor(line, registryAuthPrefix(previous))) return false
    if (isAuthFor(line, prefix)) return false

    return true
  })

  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop()

  kept.push(`registry=${url.href}`)
  if (config.auth) kept.push(`${prefix}:_auth=${basicAuth(config.auth)}`)

  return `${kept.join("\n")}\n`
}

/** 移除当前 registry 及其认证行，保留其他 `.npmrc` 配置。 */
export function removeRegistryConfig(content: string) {
  const lines = content ? content.split(/\r?\n/) : []
  const current = currentRegistryUrl(lines)
  const prefix = current ? registryAuthPrefix(current) : undefined
  const kept = lines.filter((line) => {
    if (REGISTRY_LINE.test(line)) return false
    if (prefix && isAuthFor(line, prefix)) return false

    return true
  })

  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop()

  return kept.length > 0 ? `${kept.join("\n")}\n` : ""
}

/** 查看当前 registry 以及是否配置了该 registry 的认证；不返回密码或 token。 */
export function describeRegistryConfig(content: string): RegistrySummary {
  const lines = content ? content.split(/\r?\n/) : []
  const current = currentRegistryUrl(lines)

  if (!current) return { auth: false }

  const prefix = registryAuthPrefix(current)

  return {
    registry: current.href,
    auth: lines.some((line) => isAuthFor(line, prefix)),
  }
}

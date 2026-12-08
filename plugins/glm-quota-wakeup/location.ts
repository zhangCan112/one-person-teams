/**
 * 托管服务给每个位置各加载一份插件实例，每份实例都能收到所有会话的事件。所以实例只处理自己位置上的会话。
 */

/** 两个目录是否是同一个位置。Windows 的盘符和目录名不区分大小写。 */
export function sameDirectory(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false
  const a = left.replace(/[\\/]+$/, "")
  const b = right.replace(/[\\/]+$/, "")
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
}

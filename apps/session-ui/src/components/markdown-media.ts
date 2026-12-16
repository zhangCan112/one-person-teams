import { localImagePath } from "./markdown-image"

// Inline sources cannot leave the page. Everything else (http, https, protocol-relative, unknown schemes) is stripped
// from media attributes so it can never become a network request.
function embeddedSource(value: string | null) {
  return !!value && /^(?:data|blob):/i.test(value.trim())
}

/**
 * Removes network-loadable media attributes from one element and returns the local path of a local image, which the
 * host reads instead. Message HTML must never make the browser fetch media from a remote host.
 */
export function sanitizeMediaElement(node: Element) {
  if (
    node.localName === "video" ||
    node.localName === "audio" ||
    node.localName === "source" ||
    node.localName === "track"
  ) {
    for (const name of ["src", "poster"]) {
      const value = node.getAttribute(name)

      if (value !== null && !embeddedSource(value)) node.removeAttribute(name)
    }

    node.removeAttribute("srcset")

    return
  }

  if (node.localName !== "img") return
  // Local paths are not browser URLs. Keep them inert until the host reads them.
  const path = localImagePath(node.getAttribute("src") ?? "")

  if (!path) {
    if (!embeddedSource(node.getAttribute("src"))) node.removeAttribute("src")
    node.removeAttribute("srcset")

    return
  }

  node.removeAttribute("src")
  node.removeAttribute("srcset")

  return path
}

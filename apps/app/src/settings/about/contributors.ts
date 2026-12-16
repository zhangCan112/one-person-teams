const CREDITED_CONTRIBUTORS = 16

// The About page shows a fixed count. It never calls GitHub's API, so opening Settings makes no outbound request.
export const FALLBACK_OTHER_CONTRIBUTORS = 935

export function otherContributorCount(link: string | null) {
  const total = Number.parseInt(link?.match(/[?&]page=(\d+)[^>]*>;\s*rel="last"/)?.[1] ?? "", 10)

  if (!Number.isFinite(total) || total <= CREDITED_CONTRIBUTORS) return FALLBACK_OTHER_CONTRIBUTORS

  return total - CREDITED_CONTRIBUTORS
}

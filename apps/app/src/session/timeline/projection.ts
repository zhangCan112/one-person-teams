import { createReactiveTimelineProjection } from "@opt-harness/session-ui/timeline/projection"

export { reuseTimelineRows } from "@opt-harness/session-ui/timeline/projection"

export function createTimelineProjection(input: Parameters<typeof createReactiveTimelineProjection>[0]) {
  return createReactiveTimelineProjection(input)
}

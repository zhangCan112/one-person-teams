import { motionTuning } from "@opt-harness/ui/motion-tuning"
import { createStore } from "solid-js/store"

const enabled = motionTuning.toggle("sources.enabled", {
  label: "Enabled",
  group: "Experiments",
  subsection: "Sources",
  description: "Pages a turn searched and read",
  target: '[data-component="sources-chip"]',
  experiment: true,
  value: false,
})

/** The chip fading in as its turn finishes. */
export const sourcesFade = motionTuning.spring("sources.fade", {
  label: "Fade in",
  group: "Experiments",
  subsection: "Sources",
  when: enabled,
  shipped: "smooth",
  presets: {
    snappy: { duration: 0.2, bounce: 0 },
    smooth: { duration: 0.3, bounce: 0 },
    calm: { duration: 0.45, bounce: 0 },
  },
})

/** A search opening to its results, and closing again. */
export const sourcesExpand = motionTuning.spring("sources.expand", {
  label: "Expand",
  group: "Experiments",
  subsection: "Sources",
  when: enabled,
  shipped: "smooth",
  presets: {
    snappy: { duration: 0.25, bounce: 0 },
    smooth: { duration: 0.35, bounce: 0 },
    calm: { duration: 0.45, bounce: 0 },
  },
})

const [state, setState] = createStore({ enabled: enabled() })

motionTuning.subscribe(() => setState({ enabled: enabled() }))

/** Experiment: a "N sources" chip under a reply that searched the web, opening the turn's searches in the side panel. */
export const sourcesExperiment = state

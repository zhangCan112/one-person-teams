export default {
  // Tab, command & common labels
  "tab.title": "Set staged goals",
  "command.open": "Open staged goals",
  "command.description": "Plan and manage multi-stage goals for the current session",

  // Composer pill labels
  "pill.title": "Staged goals",
  "pill.planning": "Planning stages…",
  "pill.stage": "Stage {{current}}/{{total}}",
  "pill.stagePaused": "Stage {{current}}/{{total}} · Paused",
  "pill.stageStopped": "Stage {{current}}/{{total}} · Stopped",
  "pill.stopped": "Stages stopped",
  "pill.awaiting": "Awaiting your confirmation",
  "pill.failed": "Planning failed",
  "pill.done": "{{total}}/{{total}} stages done",
  "pill.openSide": "Open in side panel",

  // Queue statuses
  "status.planning": "Planning stages",
  "status.running": "Running",
  "status.stopped": "Stopped",
  "status.awaiting": "Awaiting your confirmation",
  "status.failed": "Planning failed",
  "status.done": "All stages done",

  // Stage statuses
  "stage.pending": "Pending",
  "stage.active": "Current",
  "stage.paused": "Paused",
  "stage.complete": "Reached",
  "stage.skipped": "Skipped",
  "stage.index": "Stage {{index}}",
  "stage.waitingGoal": "Handing off to /goal…",
  "stage.rounds": "Rounds: {{used}} / {{max}}",
  "stage.skippedByUser": "Skipped by user",

  // Actions
  "action.plan": "Split & start",
  "action.planning": "Starting…",
  "action.skip": "Skip stage",
  "action.stop": "Stop advancing",
  "action.resume": "Resume",
  "action.confirm": "Confirm and continue",
  "action.retry": "Plan again",
  "action.discard": "Clear",
  "action.cancelPlanning": "Cancel",
  "action.dismiss": "Dismiss",
  "action.editUpcoming": "Edit upcoming",
  "action.addStage": "Add stage",
  "action.save": "Save changes",
  "action.cancel": "Cancel",
  "action.moveUp": "Move up",
  "action.moveDown": "Move down",
  "action.remove": "Remove stage",
  "action.reload": "Retry",

  // Confirm dialogs
  "confirm.discard.title": "Clear staged goal?",
  "confirm.discard.description": "This removes the stage list for this session. If the current stage is active, its goal will also be cleared.",
  "confirm.discard.confirm": "Clear",

  // Empty state / creation form
  "empty.heading": "Break a large goal into stages",
  "empty.body": "A side channel splits your overall goal into sequential stages and hands them to /goal one at a time. Planning and upcoming stages stay out of the conversation transcript.",
  "empty.label": "Overall goal",
  "empty.placeholder": "Describe the overall outcome you want this session to reach…",
  "empty.hint": "Press {{shortcut}} to start, or run /stages <goal> in the composer.",
  "empty.count": "{{used}} / {{max}}",

  // Panel sections
  "section.overall": "Overall goal",
  "section.stages": "Stages",
  "section.progress": "{{current}} / {{total}}",
  "section.planningBody": "Splitting the overall goal in a side channel without writing to the conversation transcript…",
  "section.noUpcoming": "No upcoming stages remaining.",
  "section.upcomingHeading": "Upcoming stages",
  "section.maxStages": "Up to {{max}} stages per queue.",
  "editor.placeholder": "Describe what this stage should reach…",
  "editor.tooLong": "Exceeds {{max}} characters ({{used}}).",
  "editor.empty": "Stage goal cannot be empty.",

  // Cross-session handoff plan
  "transfer.heading": "Hand off to a fresh session",
  "transfer.body":
    "Draft a cross-session staged-goals plan from this conversation: a handoff brief, an opening context-check stage, and the implementation stages to run in a new session. Review the proposal with Pinpoint before it is saved.",
  "transfer.hint": "Uses the current conversation as context; nothing runs until you dispatch the draft.",
  "transfer.draft": "Draft a handoff plan",
  "transfer.draftTitle": "Handoff plan draft",
  "transfer.dispatched": "Sent to a new session",
  "transfer.openSession": "Open execution session",
  "transfer.draftAgain": "Draft again",
  "transfer.brief": "Handoff brief",
  "transfer.stage": "Stage goal",
  "transfer.dispatch": "Run in a new session",
  "transfer.mode": "Mode",
  "transfer.model": "Model",
  "transfer.variant": "Variant",
  "transfer.variantDefault": "Default",
  "transfer.dispatchHint":
    "The new session gets only the brief and the current stage objective; later stages stay hidden.",
  "transfer.runNewSession": "Run in new session",
  "transfer.optionsFailed": "Could not load modes and models.",
  "transfer.optionsLoading": "Loading modes and models…",

  // Connection / unavailable states
  "unavailable.title": "Staged goals service unavailable",
  "unavailable.body": "Could not reach the staged-goals server plugin for this session. Check that the plugin is loaded on the managed service.",

  // Queue errors (from QueueErrorCode)
  "queueError.planning-failed": "Planning failed to produce a usable stage list.",
  "queueError.interrupted": "Planning was interrupted before finishing.",
  "queueError.goal-cleared": "Queue stopped because the current stage's goal was cleared.",
  "queueError.goal-replaced": "Queue stopped because the session switched to a different goal.",
  "queueError.goal-refused": "Queue stopped because /goal refused this stage.",

  // Action errors (from ActionErrorCode & transport)
  "error.title": "Staged goals action failed",
  "error.subagent": "Subagent sessions cannot run staged goals.",
  "error.goal-active": "This session already has an active goal. Finish or clear it before starting a staged goal.",
  "error.queue-active": "This session already has a staged goal in progress.",
  "error.no-queue": "This session has no staged goal queue.",
  "error.not-stopped": "Only a stopped queue can be resumed.",
  "error.not-awaiting": "Only a plan waiting for your confirmation can be confirmed to continue.",
  "error.nothing-pending": "There are no remaining stages to continue.",
  "error.no-draft": "This session has no cross-session handoff plan draft.",
  "error.already-dispatched": "This draft has already been sent to a new session.",
  "error.invalid": "The request was invalid.",
  "error.internal": "The server encountered an internal error.",
  "error.timeout": "The request timed out.",
  "error.transport": "Could not reach the staged-goals server plugin.",
}

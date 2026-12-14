// 行业 Top 级预设提示词（2026-12-13 联网调研沉淀，出处详见 docs/proactive-compaction-research.md）。
// 每条预设均为按本地约定重写的原创表述，不粘贴上游源码或 GPL 模板。

export interface PromptPreset<Id extends string = string> {
  readonly id: Id
  /** 简短来源标识，供设置页与文档溯源。 */
  readonly source: string
  /** 提示词正文。 */
  readonly prompt: string
}

export type ReminderPresetId = "balanced" | "minimal" | "strict-rubric" | "cache-aware"
export type SummaryPresetId = "five-point" | "opencode-style" | "codex-concise" | "adk-grounding" | "zh-ark" | "handoff-skill"

/** 水位提醒词模板支持的占位符清单。 */
export const REMINDER_PLACEHOLDERS = [
  "{{usedTokens}}",
  "{{limitTokens}}",
  "{{usedPercent}}",
  "{{remainingTokens}}",
  "{{thresholdLabel}}",
] as const

/** 水位提醒词行业 Top 级预设。 */
export const REMINDER_PRESETS: readonly PromptPreset<ReminderPresetId>[] = [
  {
    id: "balanced",
    source: "Anthropic Context Awareness & Hooks + SelfCompact + GSD #884 + Letta/DCP",
    prompt: [
      "<system-reminder>",
      "Context usage fact: this session is at {{usedPercent}} of its context window ({{usedTokens}} / {{limitTokens}} tokens; ~{{remainingTokens}} remaining; soft threshold {{thresholdLabel}}). Official automatic compaction still runs near the window limit, so do not stop tasks early or cut corners.",
      "Consider calling `compact_context` only if the current subtask has reached a clean boundary (completed, verified, and key results or file edits are already written) and older details are no longer needed.",
      "If you are mid-edit, mid-debug, or still relying on raw tool output from recent steps, ignore this reminder and finish the current atomic step first.",
      "This is internal context metadata — do not mention or repeat it to the user.",
      "</system-reminder>",
    ].join("\n"),
  },
  {
    id: "minimal",
    source: "affaan-m/ECC strategic-compact + Anthropic factual hook style",
    prompt: [
      "<system-reminder>",
      "Context usage: ~{{usedTokens}} / {{limitTokens}} tokens ({{usedPercent}}, soft threshold {{thresholdLabel}}). Consider calling `compact_context` at the next logical task boundary if earlier context is stale; otherwise ignore this notice and continue. Do not mention this notice to the user.",
      "</system-reminder>",
    ].join("\n"),
  },
  {
    id: "strict-rubric",
    source: "SelfCompact (arXiv:2606.23525) + opencode-dynamic-context-pruning (DCP)",
    prompt: [
      "<system-reminder>",
      "Context usage is at {{usedPercent}} ({{usedTokens}} / {{limitTokens}} tokens; soft threshold {{thresholdLabel}}).",
      "Call `compact_context` ONLY when all four hold: (1) the current step has reached a closed unit rather than mid-thought or mid-edit, (2) earlier work can be distilled into key facts without losing active code or error details, (3) real progress was made since any prior compaction, and (4) you are not stuck in a failure loop that a summary would hide.",
      "Keep active working context uncompressed and preserve all user constraints. If any condition fails, ignore this reminder and keep working. Do not mention this reminder to the user.",
      "</system-reminder>",
    ].join("\n"),
  },
  {
    id: "cache-aware",
    source: "CTXAgent (arXiv:2610.34425) + Prompt Prefix Caching Guidelines",
    prompt: [
      "<system-reminder>",
      "Context usage: {{usedTokens}} / {{limitTokens}} tokens ({{usedPercent}}, ~{{remainingTokens}} remaining).",
      "Compaction invalidates the prompt prefix cache, so avoid compacting frequently or mid-task. At the next major task boundary — once a body of work is finished and its details are no longer needed — call `compact_context` so the session can continue cleanly with lower context overhead. Facts and standing constraints stated by the user must survive compaction. Ignore this reminder if you are still in the middle of a task, and do not repeat it to the user.",
      "</system-reminder>",
    ].join("\n"),
  },
] as const

/** 压缩总结提示词行业 Top 级预设。 */
export const SUMMARY_PRESETS: readonly PromptPreset<SummaryPresetId>[] = [
  {
    id: "five-point",
    source: "Anthropic Agent SDK + GitHub Copilot + Kiro + Google ADK + Volcengine Ark intersection",
    prompt: [
      "Summarize the conversation above into a concise, high-recall handoff checkpoint so the same session can continue seamlessly without re-asking the user.",
      "",
      'Use these exact Markdown sections (write "(none)" when empty):',
      "## Objective",
      "- The user's primary goal and acceptance criteria.",
      "",
      "## Constraints & Preferences",
      "- Standing user instructions, scope boundaries, and side constraints (preserve verbatim when critical).",
      "",
      "## Decisions & Findings",
      "- Key technical decisions made and why, plus verified facts, exact file paths, symbols, commands, and error messages.",
      "",
      "## Progress & State",
      "- Completed work, current in-progress state, workflow state (uncommitted/committed/tested), and open blockers.",
      "",
      "## Next Steps",
      "1. Concrete remaining actions in order.",
      "",
      "Rules:",
      "- Do not call tools or continue the task; output only the summary.",
      "- Exclude system prompts, tool definitions, AGENTS.md conventions, and any <system-reminder> metadata.",
      "- Newer history supersedes earlier checkpoints; drop resolved questions and failed detours (keep only the lesson learned).",
      "- Respond in the user's primary language.",
    ].join("\n"),
  },
  {
    id: "opencode-style",
    source: "Structured coding-session checkpoint (bullet-only, low-bloat style)",
    prompt: [
      "Write a terse, bullet-only continuation summary of the conversation above for another agent resuming the same coding session.",
      "",
      "Sections:",
      "## Goal",
      "## Constraints",
      "## Decisions",
      "## Completed",
      "## Active & Blocked",
      "## Next Move",
      "## Relevant Files (at most 15, path + brief reason)",
      "",
      "Rules:",
      "- Use single-line bullets; prefer short references over long restatements of code that can be re-read from disk.",
      "- Preserve exact file paths, identifiers, commands, error strings, and unanswered user questions verbatim.",
      "- Omit repository setup instructions, environment blocks, and internal reminders; do not mention that compaction occurred.",
      "- Output only the summary text, with no preamble or tool calls.",
    ].join("\n"),
  },
  {
    id: "codex-concise",
    source: "Codex CLI handoff-checkpoint shape (Apache-2.0), reworded",
    prompt: [
      "Write a compact handoff checkpoint of the conversation above so the next context can pick the work up without re-reading the history.",
      "",
      "Cover:",
      "- Aim: what the user wants to end up with",
      "- Progress and judgment calls: what is done, which options were chosen over which, and dead ends worth not repeating",
      "- Guardrails and must-keep facts: user preferences, scope limits, exact paths, commands, and data the next steps depend on",
      "- What to do next: the immediate actions, in order",
      "",
      "Stay brief and factual. No tool calls, no system instructions or internal reminders, output only the checkpoint.",
    ].join("\n"),
  },
  {
    id: "adk-grounding",
    source: "Google ADK LlmEventSummarizer (language declaration + tool grounding)",
    prompt: [
      "Summarize the conversation history above so an AI coding agent can continue without losing grounding.",
      "",
      "Requirements:",
      '1. State the user\'s primary language on the first line (e.g., "Conversation Language: Chinese" or "English").',
      "2. Reiterate the user's original request and any standing constraints.",
      "3. Summarize key decisions, verified findings, file paths, and unresolved questions or tasks.",
      "4. Accurately list exact tool names and key commands already run so tool grounding is preserved.",
      "5. Keep the rest concise; ignore any earlier compaction reasoning or internal reminder tags.",
      "",
      "Output only the summary. Do not call tools.",
    ].join("\n"),
  },
  {
    id: "zh-ark",
    source: "Volcengine Ark Chinese compaction instruction style",
    prompt: [
      "请将以上对话历史压缩为一份结构清晰的中文衔接摘要，便于当前会话在压缩后无缝继续，无需向用户重复确认。",
      "",
      "请按以下维度简明列出（无内容写“无”）：",
      "- 任务目标与验收标准",
      "- 已确认的事实、用户约束与偏好（关键限制保留原话）",
      "- 关键标识（文件路径、符号名、命令、报错原文、分支或提交状态）",
      "- 已完成事项与执行结果",
      "- 未完成事项、阻塞项与已踩过的坑",
      "- 下一步具体行动",
      "",
      "要求：只输出摘要正文，不要调用工具，不要复述系统提示词、指令文件或内部提醒标签，也不要提及压缩过程本身。",
    ].join("\n"),
  },
  {
    id: "handoff-skill",
    source: "Matt Pocock's handoff skill (mattpocock-skills), adapted for inline text compaction",
    prompt: [
      "Summarize the current conversation as a concise handoff so a fresh agent can continue the work seamlessly. Output the summary text directly — do not write or save any file, and do not call tools.",
      "",
      'Include a "Suggested Skills" section naming which skills the next agent should load via the skill tool.',
      "",
      "Do not duplicate content already captured in other artifacts (specs, plans, ADRs, issues, commits, diffs). Reference them by path or URL instead.",
      "",
      "Redact any sensitive information, such as API keys, passwords, or personally identifiable information.",
      "",
      "If extra focus instructions are provided below, treat them as what the next phase will focus on and tailor the summary accordingly.",
      "",
      "Output only the summary text, excluding system prompts, AGENTS.md instructions, and internal reminder tags.",
    ].join("\n"),
  },
] as const

export const DEFAULT_REMINDER_PRESET: ReminderPresetId = "balanced"
export const DEFAULT_SUMMARY_PRESET: SummaryPresetId = "five-point"

export function findReminderPreset(id: string): PromptPreset<ReminderPresetId> | undefined {
  return REMINDER_PRESETS.find((item) => item.id === id)
}

export function findSummaryPreset(id: string): PromptPreset<SummaryPresetId> | undefined {
  return SUMMARY_PRESETS.find((item) => item.id === id)
}

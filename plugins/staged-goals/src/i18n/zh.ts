export default {
  // 页签、命令与通用标签
  "tab.title": "设置阶段目标",
  "command.open": "打开阶段目标",
  "command.description": "为当前会话规划并管理阶段目标",

  // 输入框上方胶囊
  "pill.title": "阶段目标",
  "pill.planning": "正在规划阶段…",
  "pill.stage": "阶段 {{current}}/{{total}}",
  "pill.stagePaused": "阶段 {{current}}/{{total}} · 已暂停",
  "pill.stageStopped": "阶段 {{current}}/{{total}} · 已停止",
  "pill.stopped": "阶段目标已停止",
  "pill.awaiting": "等待你确认继续",
  "pill.failed": "阶段规划失败",
  "pill.done": "已完成 {{total}}/{{total}} 阶段",
  "pill.openSide": "在侧栏打开",

  // 队列状态
  "status.planning": "正在规划阶段",
  "status.running": "进行中",
  "status.stopped": "已停止推进",
  "status.awaiting": "等待你确认",
  "status.failed": "规划失败",
  "status.done": "全部阶段已达成",

  // 阶段状态
  "stage.pending": "待开始",
  "stage.active": "当前阶段",
  "stage.paused": "已暂停",
  "stage.complete": "已达成",
  "stage.skipped": "已跳过",
  "stage.index": "阶段 {{index}}",
  "stage.waitingGoal": "正在交给 /goal…",
  "stage.rounds": "续行：{{used}} / {{max}}",
  "stage.skippedByUser": "已由用户跳过",

  // 动作按钮
  "action.plan": "规划并开始",
  "action.planning": "正在提交…",
  "action.skip": "跳过此阶段",
  "action.stop": "停止推进",
  "action.resume": "继续推进",
  "action.confirm": "确认并继续",
  "action.retry": "重新规划",
  "action.discard": "清除",
  "action.cancelPlanning": "取消规划",
  "action.dismiss": "关闭",
  "action.editUpcoming": "编辑后续阶段",
  "action.addStage": "添加阶段",
  "action.save": "保存修改",
  "action.cancel": "取消",
  "action.moveUp": "上移",
  "action.moveDown": "下移",
  "action.remove": "删除阶段",
  "action.reload": "重试",

  // 确认弹窗
  "confirm.discard.title": "清除阶段目标？",
  "confirm.discard.description": "将删除当前会话的阶段清单。如果当前阶段仍是会话的目标，也会一并清除。",
  "confirm.discard.confirm": "清除",

  // 空态与创建表单
  "empty.heading": "把总目标规划成几个阶段",
  "empty.body": "通过侧通道把总目标规划成顺序阶段，逐阶段交给官方 /goal 推进；规划过程和待开始阶段不进入会话记录。",
  "empty.label": "总目标",
  "empty.placeholder": "写下你希望这个会话最终达成的整体目标…",
  "empty.hint": "按 {{shortcut}} 开始，或在输入框里运行 /stages <总目标>。",
  "empty.count": "{{used}} / {{max}}",

  // 侧栏分区
  "section.overall": "总目标",
  "section.stages": "阶段清单",
  "section.progress": "{{current}} / {{total}}",
  "section.planningBody": "正在侧通道拆分总目标，不会写入主会话记录…",
  "section.noUpcoming": "后面没有待开始的阶段了。",
  "section.upcomingHeading": "待开始阶段",
  "section.maxStages": "一个队列最多 {{max}} 个阶段。",
  "editor.placeholder": "描述这个阶段要达成的目标…",
  "editor.tooLong": "超出 {{max}} 字上限（当前 {{used}} 字）。",
  "editor.empty": "阶段目标不能为空。",

  // 跨会话交接计划
  "transfer.heading": "交接给新会话",
  "transfer.body":
    "基于当前对话起草跨会话阶段计划：交接简报、理解上下文的开场阶段，以及在新会话里逐阶段执行的目标。保存前先用 Pinpoint 评审。",
  "transfer.hint": "以当前对话为上下文；派发前不会创建会话或开始执行。",
  "transfer.draft": "起草交接计划",
  "transfer.draftTitle": "交接计划草稿",
  "transfer.dispatched": "已在新会话执行",
  "transfer.openSession": "打开执行会话",
  "transfer.draftAgain": "重新起草",
  "transfer.brief": "交接简报",
  "transfer.stage": "阶段目标",
  "transfer.dispatch": "在新会话执行",
  "transfer.mode": "模式",
  "transfer.model": "模型",
  "transfer.variant": "变体",
  "transfer.variantDefault": "默认",
  "transfer.dispatchHint": "新会话只拿到交接简报与当前阶段目标，看不到后续阶段。",
  "transfer.runNewSession": "在新会话执行",
  "transfer.optionsFailed": "无法加载模式与模型清单。",
  "transfer.optionsLoading": "正在加载模式与模型…",

  // 连接异常
  "unavailable.title": "无法连接阶段目标服务",
  "unavailable.body": "未能连上当前会话的 staged-goals 服务端插件，请确认托管服务已加载该插件。",

  // 队列错误（QueueErrorCode）
  "queueError.planning-failed": "未能规划出可用的阶段清单。",
  "queueError.interrupted": "规划在完成前被中断。",
  "queueError.goal-cleared": "当前阶段的目标已被清除，队列已停止推进。",
  "queueError.goal-replaced": "会话切换到了其他目标，队列已停止推进。",
  "queueError.goal-refused": "官方 /goal 未接受该阶段的目标，队列已停止推进。",

  // 动作错误（ActionErrorCode 与传输错误）
  "error.title": "操作未完成",
  "error.subagent": "子会话不能创建阶段目标。",
  "error.goal-active": "当前会话已有进行中的目标，请先等待达成或清除后再创建阶段目标。",
  "error.queue-active": "当前会话已有正在规划或进行中的阶段目标。",
  "error.no-queue": "当前会话没有阶段目标队列。",
  "error.not-stopped": "只有已停止的队列才能继续推进。",
  "error.not-awaiting": "只有等待你确认的阶段目标才能确认继续。",
  "error.nothing-pending": "没有剩余的待开始阶段可继续。",
  "error.no-draft": "当前会话没有交接计划草稿。",
  "error.already-dispatched": "这份交接计划已经派发到新会话。",
  "error.invalid": "提交的内容无效。",
  "error.internal": "服务端处理时发生内部错误。",
  "error.timeout": "请求超时，请稍后再试。",
  "error.transport": "无法连接 staged-goals 服务端插件。",
}

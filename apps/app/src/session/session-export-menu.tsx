import { Menu } from "@opt-harness/ui/menu"
import { useLanguage } from "@/runtime/i18n/language"
import type { SessionExportFormat } from "@/session/commands/export"

export function SessionExportMenu(props: { disabled?: boolean; onExport: (format: SessionExportFormat) => void }) {
  const language = useLanguage()

  return (
    <Menu.Sub gutter={4} overflowPadding={16} overlap>
      <Menu.SubTrigger disabled={props.disabled} class="[&_[data-slot=menu-v2-item-chevron]]:text-v2-icon-icon-muted">
        <span>{language.t("common.export")}</span>
      </Menu.SubTrigger>
      <Menu.Portal>
        <Menu.SubContent class="min-w-[140px]">
          <Menu.Item onSelect={() => props.onExport("json")}>{language.t("session.exportJson")}</Menu.Item>
          <Menu.Item onSelect={() => props.onExport("markdown")}>{language.t("session.exportMarkdown")}</Menu.Item>
        </Menu.SubContent>
      </Menu.Portal>
    </Menu.Sub>
  )
}

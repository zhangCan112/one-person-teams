import { For, Show, type JSX } from "solid-js"
import { EmptyState } from "./empty-state"

export type TableAlign = "start" | "center" | "end"

export interface TableColumn<T> {
  key: string
  header: JSX.Element
  cell: (row: T, index: number) => JSX.Element
  align?: TableAlign
  width?: string
  class?: string
}

export interface DataTableProps<T> {
  rows: readonly T[]
  columns: readonly TableColumn<T>[]
  ariaLabel?: string
  /** 视觉隐藏的表格说明。 */
  caption?: string
  empty?: JSX.Element
  /** 给出行就渲染成可点击/可键盘激活的行（Enter / Space）。 */
  onRowActivate?: (row: T) => void
  rowActive?: (row: T) => boolean
  rowLabel?: (row: T) => string
  rowTitle?: (row: T) => string
  showHeader?: boolean
  class?: string
}

export function DataTable<T>(props: DataTableProps<T>) {
  const interactive = () => props.onRowActivate !== undefined
  const activate = (row: T) => props.onRowActivate?.(row)
  const cls = () => ["uikit-table-wrap", props.class].filter(Boolean).join(" ")
  const head = () => props.showHeader ?? true

  const cellClass = (column: TableColumn<T>) => ["uikit-table-cell", column.class].filter(Boolean).join(" ")

  return (
    <Show when={props.rows.length > 0} fallback={<EmptyState>{props.empty}</EmptyState>}>
      <div class={cls()}>
        <table class="uikit-table" aria-label={props.ariaLabel}>
          <Show when={props.caption}>
            <caption class="uikit-sr-only">{props.caption}</caption>
          </Show>
          <Show when={head()}>
            <thead>
              <tr>
                <For each={props.columns}>
                  {(column) => (
                    <th
                      scope="col"
                      class={cellClass(column)}
                      data-align={column.align ?? "start"}
                      style={column.width ? { width: column.width } : undefined}
                    >
                      {column.header}
                    </th>
                  )}
                </For>
              </tr>
            </thead>
          </Show>
          <tbody>
            <For each={props.rows}>
              {(row, rowIndex) => (
                <tr
                  class={[
                    interactive() ? "uikit-table-row-click" : "",
                    props.rowActive?.(row) ? "uikit-table-row-active" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  tabIndex={interactive() ? 0 : undefined}
                  title={props.rowTitle?.(row)}
                  aria-label={props.rowLabel?.(row)}
                  onClick={interactive() ? () => activate(row) : undefined}
                  onKeyDown={
                    interactive()
                      ? (event) => {
                          if (event.key !== "Enter" && event.key !== " ") return
                          event.preventDefault()
                          activate(row)
                        }
                      : undefined
                  }
                >
                  <For each={props.columns}>
                    {(column) => (
                      <td class={cellClass(column)} data-align={column.align ?? "start"}>
                        {column.cell(row, rowIndex())}
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </Show>
  )
}

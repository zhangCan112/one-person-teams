import {
  BarChart,
  DataTable,
  DonutChart,
  EmptyState,
  ErrorState,
  Heatmap,
  MiniDonut,
  RankingList,
  Stat,
} from "./index"

const dayData = [
  { key: "2026-12-03", label: "12-03", values: { tokens: 1200, cost: 0.2 }, title: "12-03 · 1.2K · $0.2" },
  { key: "2026-12-04", label: "12-04", values: { tokens: 2400, cost: 0.5 }, title: "12-04 · 2.4K · $0.5" },
  { key: "2026-12-05", label: "12-05", values: { tokens: 800, cost: 0.1 }, title: "12-05 · 800 · $0.1" },
  { key: "2026-12-06", label: "12-06", values: { tokens: 3200, cost: 0.9 }, title: "12-06 · 3.2K · $0.9" },
  { key: "2026-12-07", label: "12-07", values: { tokens: 1600, cost: 0.3 }, title: "12-07 · 1.6K · $0.3" },
  { key: "2026-12-08", label: "12-08", values: { tokens: 2800, cost: 0.7 }, title: "12-08 · 2.8K · $0.7" },
  { key: "2026-12-09", label: "12-09", values: { tokens: 4000, cost: 1.2 }, title: "12-09 · 4K · $1.2" },
]

const slices = [
  { label: "Cache read", value: 850, color: "var(--v2-text-text-accent)" },
  { label: "Input", value: 100, color: "var(--v2-state-fg-warning)" },
  { label: "Output", value: 20, color: "var(--v2-state-fg-success)" },
  { label: "Reasoning", value: 30, color: "var(--v2-agent-writer-solid)" },
  { label: "Cache write", value: 50, color: "var(--v2-agent-plan-solid)" },
]

const ranking = [
  { name: "read", calls: 52, failed: 2 },
  { name: "bash", calls: 31, failed: 0 },
  { name: "edit", calls: 24, failed: 1 },
  { name: "skill", calls: 12, failed: 0 },
  { name: "write", calls: 8, failed: 0 },
]

const rows = [
  { id: "1", title: "Fix token accounting in cache read path", status: "Failed", time: "12-09 14:03" },
  { id: "2", title: "Investigate interrupted summarization run", status: "Interrupted", time: "12-08 09:41" },
  { id: "3", title: "Review plugin loading performance across projects", status: "Failed", time: "12-07 18:22" },
]

const activity = Array.from({ length: 90 }, (_, index) => {
  const day = new Date(2026, 8, 1 + index)
  const month = String(day.getMonth() + 1).padStart(2, "0")
  const date = String(day.getDate()).padStart(2, "0")

  return { date: `2026-${month}-${date}`, steps: index % 7 === 0 ? 0 : (index % 5) * 600 }
})

export default {
  title: "UI/UI Kit",
  parameters: { layout: "fullscreen" },
  render: () => (
    <div class="min-h-screen overflow-x-hidden bg-v2-background-bg-base p-4 text-v2-text-text-base">
      <div class="mx-auto flex w-full max-w-[1200px] min-w-0 flex-col gap-4">
        <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Sessions" value="128" sub="6 subagents · 2 archived" />
          <Stat label="Token usage" value="1.23M" sub="42 prompts · 128 steps" />
          <Stat label="Estimated cost" value="$12.40" sub="Actual $9.10 · Ref $3.30" />
          <Stat label="Interrupted" value="3" sub="1 failed" />
          <Stat label="Tool calls" value="486" sub="7 failed" />
          <Stat label="Active days" value="12" sub="4-day streak" />
        </div>

        <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <section class="min-w-0 rounded-[10px] bg-v2-background-bg-layer-01 p-3">
            <h2 class="mb-2 text-xs font-medium text-v2-text-text-muted">Usage by day</h2>
            <BarChart data={dayData} series={[{ key: "tokens" }, { key: "cost", minMax: Number.EPSILON }]} ariaLabel="Usage by day" />
          </section>
          <section class="min-w-0 rounded-[10px] bg-v2-background-bg-layer-01 p-3">
            <h2 class="mb-2 text-xs font-medium text-v2-text-text-muted">Token breakdown</h2>
            <DonutChart slices={slices} center={<span>1.05K</span>} formatValue={(value) => String(value)} ariaLabel="Token breakdown" />
          </section>
          <section class="min-w-0 rounded-[10px] bg-v2-background-bg-layer-01 p-3">
            <h2 class="mb-2 text-xs font-medium text-v2-text-text-muted">Activity</h2>
            <Heatmap activity={activity} locale="en" less="Less" more="More" ariaLabel="Activity" />
          </section>
          <section class="min-w-0 rounded-[10px] bg-v2-background-bg-layer-01 p-3">
            <h2 class="mb-2 text-xs font-medium text-v2-text-text-muted">Tool ranking</h2>
            <RankingList
              items={ranking}
              label={(item) => item.name}
              value={(item) => `×${item.calls}`}
              ratio={(item) => item.calls / 52}
              flag={(item) => (item.failed > 0 ? `${item.failed} failed` : undefined)}
              tones
              empty="No data"
              ariaLabel="Tool ranking"
            />
            <h2 class="mt-4 mb-2 text-xs font-medium text-v2-text-text-muted">Skill filter (interactive)</h2>
            <RankingList
              items={ranking.slice(0, 3)}
              label={(item) => item.name}
              value={(item) => `×${item.calls}`}
              ratio={(item) => item.calls / 52}
              onSelect={() => undefined}
              active={(item) => item.name === "read"}
              tones
              toneOffset={3}
              empty="No data"
            />
          </section>
        </div>

        <section class="min-w-0 rounded-[10px] bg-v2-background-bg-layer-01 p-3">
          <h2 class="mb-2 text-xs font-medium text-v2-text-text-muted">Issue sessions</h2>
          <DataTable
            rows={rows}
            columns={[
              { key: "title", header: "Session", cell: (row) => row.title },
              { key: "status", header: "Status", align: "end", cell: (row) => row.status },
              { key: "time", header: "Updated", align: "end", cell: (row) => row.time },
            ]}
            onRowActivate={() => undefined}
            ariaLabel="Issue sessions"
          />
        </section>

        <div class="flex flex-wrap items-center gap-4">
          <MiniDonut slices={slices} title="Token mix" formatValue={(value) => String(value)} />
          <EmptyState text="No data" />
          <ErrorState message="Failed to load data" actionLabel="Retry" onAction={() => undefined} />
        </div>
      </div>
    </div>
  ),
}

export const Overview = {}

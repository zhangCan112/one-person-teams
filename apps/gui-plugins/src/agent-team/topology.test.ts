import { describe, expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client/promise"
import { resolveCost } from "@opencode/plugin/gui"
import {
  buildTopology,
  directoryLabel,
  discoverMentionedChildIDs,
  extractParentCommunications,
  filterTopology,
  findRootSessionID,
  formatClock,
  formatVariant,
  nodeDurationMs,
  normalizeDirectory,
  reasoningVariant,
  tokenShares,
} from "./topology"
import { layoutTopology } from "./layout"
import { computeFitTransform, computeFocusTransform, computeZoomTransform } from "./viewport"

function makeSession(
  id: string,
  extra: Partial<SessionInfo> & { created?: number; updated?: number } = {},
): SessionInfo {
  const created = extra.created ?? 1_000
  const updated = extra.updated ?? created + 500
  return {
    id,
    projectID: "proj_1",
    cost: extra.cost ?? 0,
    tokens: extra.tokens ?? { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
    time: extra.time ?? { created, updated, idle: updated },
    location: { directory: "/repo" } as SessionInfo["location"],
    ...extra,
  }
}

function subagentToolMessage(
  msgID: string,
  toolID: string,
  created: number,
  input: Record<string, unknown>,
  opts: {
    status?: "completed" | "running" | "error"
    metadata?: Record<string, unknown>
    text?: string
    completed?: number
  } = {},
): SessionMessageInfo {
  const status = opts.status ?? "completed"
  const state =
    status === "completed"
      ? {
          status: "completed" as const,
          input,
          content: [{ type: "text" as const, text: opts.text ?? "Subagent started." }],
          metadata: opts.metadata,
        }
      : status === "running"
        ? {
            status: "running" as const,
            input,
            metadata: opts.metadata,
          }
        : {
            status: "error" as const,
            input,
            error: { type: "unknown", message: "boom" },
            metadata: opts.metadata,
          }

  return {
    id: msgID,
    type: "assistant",
    agent: "build",
    model: { id: "m1", providerID: "p1" },
    time: { created, completed: opts.completed ?? created + 100 },
    content: [
      {
        type: "tool",
        id: toolID,
        name: "subagent",
        state: state as never,
        time: { created, ran: created + 10, completed: opts.completed ?? created + 80 },
      },
    ],
  } as unknown as SessionMessageInfo
}

function reportMessage(
  msgID: string,
  created: number,
  childID: string,
  body: string,
  state = "completed",
): SessionMessageInfo {
  return {
    id: msgID,
    type: "synthetic",
    description: "Explore report",
    text: `<background-result kind="subagent" sessionID="${childID}" state="${state}" description="Explore report">\n${body}\n</background-result>`,
    metadata: { source: "subagent", childID, agent: "explore", state },
    time: { created },
  } as unknown as SessionMessageInfo
}

describe("agent-team topology", () => {
  test("walks upward from grandchild to root and protects against cycles", () => {
    const root = makeSession("ses_root")
    const child = makeSession("ses_child", { parentID: "ses_root" })
    const grand = makeSession("ses_grand", { parentID: "ses_child" })
    const map = new Map([root, child, grand].map((s) => [s.id, s]))

    expect(findRootSessionID("ses_grand", map)).toBe("ses_root")

    const cycA = makeSession("ses_a", { parentID: "ses_b" })
    const cycB = makeSession("ses_b", { parentID: "ses_a" })
    const cycMap = new Map([cycA, cycB].map((s) => [s.id, s]))
    expect(["ses_a", "ses_b"]).toContain(findRootSessionID("ses_a", cycMap))
  })

  test("builds multi-level root -> child -> grandchild topology with native communications", () => {
    const root = makeSession("ses_root", {
      title: "Implement topology",
      agent: "build",
      created: 1_000,
      cost: 0.05,
      model: { providerID: "p1", id: "glm-5.4" },
    })
    const childA = makeSession("ses_child_a", {
      parentID: "ses_root",
      title: "Inspect API",
      outcome: "succeeded",
      created: 2_000,
      cost: 0.02,
      model: { providerID: "p1", id: "glm-5.4", variant: "low" },
    })
    const childB = makeSession("ses_child_b", {
      parentID: "ses_root",
      title: "Write UI",
      created: 3_000,
      cost: 0.03,
    })
    const grand = makeSession("ses_grand", {
      parentID: "ses_child_a",
      agent: "explore",
      title: "Check types",
      outcome: "succeeded",
      created: 2_500,
      cost: 0.01,
    })

    const messages = new Map<string, SessionMessageInfo[]>([
      [
        "ses_root",
        [
          subagentToolMessage(
            "m1",
            "t1",
            1_950,
            { agent: "explore", description: "Inspect API", prompt: "Read client d.ts" },
            { metadata: { sessionID: "ses_child_a" } },
          ),
          reportMessage("m2", 4_000, "ses_child_a", "Found session.sync API."),
          subagentToolMessage(
            "m3",
            "t2",
            4_100,
            { agent: "explore", sessionID: "ses_child_a", description: "Check child pagination", prompt: "Verify limit" },
            { metadata: { sessionID: "ses_child_a" } },
          ),
          subagentToolMessage(
            "m4",
            "t3",
            2_950,
            { agent: "general", description: "Write UI", prompt: "Build topology view" },
            { text: "Started (sessionID: ses_child_b)" },
          ),
        ],
      ],
      [
        "ses_child_a",
        [
          subagentToolMessage(
            "mc1",
            "tc1",
            2_450,
            { agent: "explore", description: "Check types", prompt: "Verify SessionInfo" },
            { completed: 2_480 },
          ),
        ],
      ],
    ])

    const graph = buildTopology({
      currentSessionID: "ses_grand",
      sessions: [root, childA, childB, grand],
      statusOf: (id) => (id === "ses_child_b" ? "running" : "idle"),
      messagesOf: (id) => messages.get(id) ?? [],
      untitledLabel: "Untitled",
    })

    expect(graph.rootID).toBe("ses_root")
    expect(graph.stats.total).toBe(4)
    expect(graph.stats.running).toBe(1)
    expect(graph.stats.maxDepth).toBe(2)
    expect(graph.stats.actualCost).toBeCloseTo(0.11, 5)
    expect(graph.stats.referenceCost).toBe(0)
    expect(graph.stats.totalTokens).toBe(600)

    const nodeGrand = graph.nodes.get("ses_grand")!
    expect(nodeGrand.isCurrent).toBe(true)
    expect(nodeGrand.depth).toBe(2)
    expect(nodeGrand.totalTokens).toBe(150)

    // The thinking effort is the session's model variant; unset and `default` both read as no effort.
    expect(graph.nodes.get("ses_root")?.variant).toBeUndefined()
    expect(graph.nodes.get("ses_child_a")?.variant).toBe("low")
    expect(reasoningVariant("default")).toBeUndefined()
    expect(reasoningVariant("  ")).toBeUndefined()
    expect(reasoningVariant("high")).toBe("high")
    expect(formatVariant("high")).toBe("High")

    const nodeChildA = graph.nodes.get("ses_child_a")!
    expect(nodeChildA.agent).toBe("explore")
    expect(nodeChildA.delegateCount).toBe(2)
    expect(nodeChildA.reportCount).toBe(1)

    const edgeToA = graph.edgeByChild.get("ses_child_a")!
    expect(edgeToA.events.map((e) => e.kind)).toEqual(["delegate", "report", "followup"])
    expect(edgeToA.events[1]?.body).toBe("Found session.sync API.")

    const edgeToGrand = graph.edgeByChild.get("ses_grand")!
    expect(edgeToGrand.events.length).toBe(1)
    expect(edgeToGrand.events[0]?.body).toBe("Verify SessionInfo")
  })

  test("running filter retains ancestors to keep tree connected", () => {
    const root = makeSession("ses_root", { created: 1_000 })
    const doneChild = makeSession("ses_done", { parentID: "ses_root", outcome: "succeeded", created: 2_000 })
    const busyParent = makeSession("ses_mid", { parentID: "ses_root", created: 2_500 })
    const runningGrand = makeSession("ses_leaf", { parentID: "ses_mid", created: 3_000 })

    const full = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, doneChild, busyParent, runningGrand],
      statusOf: (id) => (id === "ses_leaf" ? "running" : "idle"),
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    const filtered = filterTopology(full, "running")
    expect(filtered.orderedNodeIDs).toEqual(["ses_root", "ses_mid", "ses_leaf"])
    expect(filtered.edges.length).toBe(2)
  })

  test("discovers mentioned child session IDs and computes non-overlapping LR/TB layouts", () => {
    const root = makeSession("ses_root", { created: 1_000 })
    const c1 = makeSession("ses_c1", { parentID: "ses_root", created: 2_000 })
    const c2 = makeSession("ses_c2", { parentID: "ses_root", created: 3_000 })
    const g1 = makeSession("ses_g1", { parentID: "ses_c1", created: 4_000 })

    const msgs = [
      subagentToolMessage("m1", "t1", 1_900, { agent: "explore" }, { metadata: { sessionID: "ses_c1" } }),
      subagentToolMessage("m2", "t2", 2_900, { agent: "general" }, { text: "Background (sessionID: ses_c2)" }),
    ]
    expect(discoverMentionedChildIDs(msgs).sort()).toEqual(["ses_c1", "ses_c2"])

    const comm = extractParentCommunications("ses_root", msgs, [c1, c2])
    expect(comm.eventsByChild.get("ses_c1")?.length).toBe(1)
    expect(comm.eventsByChild.get("ses_c2")?.length).toBe(1)

    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, c1, c2, g1],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    for (const dir of ["lr", "tb"] as const) {
      const lay = layoutTopology(graph, dir)
      expect(lay.nodes.length).toBe(4)
      expect(lay.edges.length).toBe(3)
      for (let i = 0; i < lay.nodes.length; i++) {
        for (let j = i + 1; j < lay.nodes.length; j++) {
          const a = lay.nodes[i]!
          const b = lay.nodes[j]!
          const separated =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y
          expect(separated).toBe(true)
        }
      }
    }
  })

  test("TB layout wraps flat two-level children into left-aligned rows that fit 100% viewport width with orthogonal edges", () => {
    const root = makeSession("ses_root", { created: 100 })
    const children = Array.from({ length: 7 }, (_, idx) =>
      makeSession(`ses_c${idx + 1}`, { parentID: "ses_root", created: 200 + idx }),
    )
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, ...children],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    // 1440px viewport fits 4 cards per row at 100% zoom -> 7 children wrap into 4 + 3 rows.
    const wrapped = layoutTopology(graph, "tb", { viewportWidth: 1_440 })
    const positionedChildren = children.map((c) => wrapped.nodeById.get(c.id)!)

    // Row 0: c1..c4 share the same y; Row 1: c5..c7 share a lower y and left-align to c1..c3.
    const row0Y = positionedChildren[0]!.y
    const row1Y = positionedChildren[4]!.y
    expect(row1Y).toBeGreaterThan(row0Y + positionedChildren[0]!.height)
    for (let i = 0; i < 4; i++) expect(positionedChildren[i]!.y).toBe(row0Y)
    for (let i = 4; i < 7; i++) {
      expect(positionedChildren[i]!.y).toBe(row1Y)
      expect(positionedChildren[i]!.x).toBe(positionedChildren[i - 4]!.x)
    }

    // All nodes are non-overlapping and edges use orthogonal segments (L / Q) rather than cubic Bezier (C).
    for (let i = 0; i < wrapped.nodes.length; i++) {
      for (let j = i + 1; j < wrapped.nodes.length; j++) {
        const a = wrapped.nodes[i]!
        const b = wrapped.nodes[j]!
        const separated =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        expect(separated).toBe(true)
      }
    }
    expect(wrapped.edges.length).toBe(7)
    for (const edge of wrapped.edges) {
      expect(edge.path.includes(" C ")).toBe(false)
      expect(edge.path.includes(" L ")).toBe(true)
    }

    // When all children fit in one row at 100% zoom, stay single-row.
    const wide = layoutTopology(graph, "tb", { viewportWidth: 3_000 })
    const wideChildren = children.map((c) => wide.nodeById.get(c.id)!)
    for (const child of wideChildren) expect(child.y).toBe(wideChildren[0]!.y)

    // When a grandchild exists (3 levels), keep standard tree layout without wrapping.
    const grandchild = makeSession("ses_g1", { parentID: "ses_c1", created: 300 })
    const deepGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, ...children, grandchild],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const deepLayout = layoutTopology(deepGraph, "tb", { viewportWidth: 1_440 })
    const deepChildren = children.map((c) => deepLayout.nodeById.get(c.id)!)
    for (const child of deepChildren) expect(child.y).toBe(deepChildren[0]!.y)
  })

  test("top-left anchors solo and single-child graphs to top-left while keeping multi-child parents vertically centered", () => {
    const viewport = { width: 1_200, height: 800 }

    // 1. Solo root node sits at (28, 28) in top-left mode and centered in center mode.
    const soloGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [makeSession("ses_root", { created: 1_000 })],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const soloLayout = layoutTopology(soloGraph, "lr")
    const soloNode = soloLayout.nodeById.get("ses_root")!
    const soloTopLeft = computeFitTransform(soloLayout, viewport, "top-left")
    expect(soloNode.x * soloTopLeft.zoom + soloTopLeft.x).toBe(28)
    expect(soloNode.y * soloTopLeft.zoom + soloTopLeft.y).toBe(28)

    const soloCenter = computeFitTransform(soloLayout, viewport, "center")
    expect(soloNode.x * soloCenter.zoom + soloCenter.x).toBe((viewport.width - soloNode.width) / 2)
    expect(soloNode.y * soloCenter.zoom + soloCenter.y).toBe((viewport.height - soloNode.height) / 2)

    // 2. Root + 1 child: both stay top-aligned at y = 28.
    const pairGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000 }),
        makeSession("ses_c1", { parentID: "ses_root", created: 2_000 }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const pairLayout = layoutTopology(pairGraph, "lr")
    const pairFit = computeFitTransform(pairLayout, viewport, "top-left")
    expect(pairLayout.nodeById.get("ses_root")!.y * pairFit.zoom + pairFit.y).toBe(28)
    expect(pairLayout.nodeById.get("ses_c1")!.y * pairFit.zoom + pairFit.y).toBe(28)

    // 3. Root + 4 children, where child 2 spawns 3 grandchildren:
    // top-most child starts at y = 28, child 2 centers on its 3 grandchildren, and root centers on the 4 children's span.
    const multiGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000 }),
        makeSession("ses_c1", { parentID: "ses_root", created: 2_000 }),
        makeSession("ses_c2", { parentID: "ses_root", created: 2_100 }),
        makeSession("ses_c3", { parentID: "ses_root", created: 2_200 }),
        makeSession("ses_c4", { parentID: "ses_root", created: 2_300 }),
        makeSession("ses_g1", { parentID: "ses_c2", created: 3_000 }),
        makeSession("ses_g2", { parentID: "ses_c2", created: 3_100 }),
        makeSession("ses_g3", { parentID: "ses_c2", created: 3_200 }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const multiLayout = layoutTopology(multiGraph, "lr")
    const multiFit = computeFitTransform(multiLayout, viewport, "top-left")

    const screenY = (id: string) => multiLayout.nodeById.get(id)!.y * multiFit.zoom + multiFit.y
    const screenX = (id: string) => multiLayout.nodeById.get(id)!.x * multiFit.zoom + multiFit.x

    expect(screenX("ses_root")).toBe(28)
    expect(screenY("ses_c1")).toBe(28)

    // Child 2 vertically centers against its 3 grandchildren (g1..g3).
    const c2Center = multiLayout.nodeById.get("ses_c2")!.y + multiLayout.nodeById.get("ses_c2")!.height / 2
    const gSpanCenter =
      (multiLayout.nodeById.get("ses_g1")!.y +
        multiLayout.nodeById.get("ses_g3")!.y +
        multiLayout.nodeById.get("ses_g3")!.height) /
      2
    expect(c2Center).toBeCloseTo(gSpanCenter, 5)

    // Root vertically centers against the full vertical span of its 4 children (c1..c4).
    const rootCenter = multiLayout.nodeById.get("ses_root")!.y + multiLayout.nodeById.get("ses_root")!.height / 2
    const fullSpanCenter =
      (multiLayout.nodeById.get("ses_c1")!.y +
        multiLayout.nodeById.get("ses_c4")!.y +
        multiLayout.nodeById.get("ses_c4")!.height) /
      2
    expect(rootCenter).toBeCloseTo(fullSpanCenter, 5)
  })

  test("names each workspace against the root's directory: the same tree stays plain, and every other directory gets its own hue at any depth", () => {
    const at = (directory: string) => ({ directory }) as unknown as SessionInfo["location"]
    const sessions = [
      makeSession("ses_root", { created: 1_000, location: at("E:\\repo") }),
      // The root's own directory, written with another drive-letter case, slash and a trailing separator.
      makeSession("ses_c1", { parentID: "ses_root", created: 2_000, location: at("e:/repo/") }),
      makeSession("ses_c2", { parentID: "ses_root", created: 2_100, location: at("E:\\repo\\apps\\app") }),
      makeSession("ses_c3", { parentID: "ses_root", created: 2_200, location: at("E:\\repo-wt\\a") }),
      makeSession("ses_g1", { parentID: "ses_c3", created: 3_000, location: at("E:\\repo-wt\\a") }),
      makeSession("ses_g2", { parentID: "ses_c3", created: 3_100, location: at("E:\\repo-wt\\b") }),
      makeSession("ses_g3", { parentID: "ses_g2", created: 4_000, location: at("D:\\elsewhere"), projectID: "proj_2" }),
    ]
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions,
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    expect(graph.mainDirectory).toBe("E:\\repo")

    const workspace = (id: string) => graph.nodes.get(id)!.workspace
    expect(workspace("ses_root")).toEqual({ kind: "main", directory: "E:\\repo", label: "repo", tone: -1 })
    expect(workspace("ses_c1").kind).toBe("main")
    expect(workspace("ses_c2")).toEqual({
      kind: "subfolder",
      directory: "E:\\repo\\apps\\app",
      label: "apps\\app",
      tone: -1,
    })
    expect(workspace("ses_c3")).toMatchObject({ kind: "worktree", directory: "E:\\repo-wt\\a", label: "a", tone: 0 })

    // A grandchild in its parent's worktree shares the parent's hue; one in a new worktree takes the next hue.
    expect(workspace("ses_g1").tone).toBe(0)
    expect(workspace("ses_g2")).toMatchObject({ kind: "worktree", label: "b", tone: 1 })
    expect(workspace("ses_g3")).toMatchObject({ kind: "other", label: "elsewhere", tone: 2 })

    const crosses = (id: string) => graph.edgeByChild.get(id)!.changesWorkspace
    expect(crosses("ses_c1")).toBe(false)
    expect(crosses("ses_c2")).toBe(false)
    expect(crosses("ses_c3")).toBe(true)
    expect(crosses("ses_g1")).toBe(false)
    expect(crosses("ses_g2")).toBe(true)
    expect(crosses("ses_g3")).toBe(true)

    expect(graph.workspaces).toEqual([
      { directory: "E:\\repo-wt\\a", label: "a", kind: "worktree", tone: 0, count: 2 },
      { directory: "E:\\repo-wt\\b", label: "b", kind: "worktree", tone: 1, count: 1 },
      { directory: "D:\\elsewhere", label: "elsewhere", kind: "other", tone: 2, count: 1 },
    ])

    expect(filterTopology(graph, "all")).toBe(graph)

    // Until the root's directory is known, nothing is called separate from it.
    const unknown = buildTopology({
      currentSessionID: "ses_c3",
      sessions: sessions.filter((session) => session.id !== "ses_root"),
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    expect(unknown.rootID).toBe("ses_root")
    expect(unknown.mainDirectory).toBeUndefined()
    expect(unknown.nodes.get("ses_g2")!.workspace).toMatchObject({ kind: "main", tone: -1 })
    expect(unknown.workspaces).toEqual([])

    expect(directoryLabel("C:/Users/someone/.local/share/opencode/worktree/189287/clever-island")).toBe("clever-island")
    expect(normalizeDirectory("E:\\Repo\\")).toBe(normalizeDirectory("e:/repo"))
  })

  test("under the running filter the hues count only the workspaces still on screen", () => {
    const at = (directory: string) => ({ directory }) as unknown as SessionInfo["location"]
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000, location: at("E:\\repo") }),
        makeSession("ses_a", { parentID: "ses_root", created: 2_000, location: at("E:\\repo-wt\\a") }),
        makeSession("ses_b", { parentID: "ses_root", created: 2_100, location: at("E:\\repo-wt\\b") }),
      ],
      statusOf: (id) => (id === "ses_b" ? "running" : "idle"),
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    expect(graph.workspaces.map((workspace) => [workspace.label, workspace.tone, workspace.count])).toEqual([
      ["a", 0, 1],
      ["b", 1, 1],
    ])

    const filtered = filterTopology(graph, "running")
    expect(filtered.orderedNodeIDs).toEqual(["ses_root", "ses_b"])
    expect(filtered.nodes.get("ses_b")!.workspace.tone).toBe(0)
    expect(filtered.workspaces).toEqual([
      { directory: "E:\\repo-wt\\b", label: "b", kind: "worktree", tone: 0, count: 1 },
    ])
  })

  test("treats another projectID with the same canonical repository directory as a worktree, while keeping global and other repos as other", () => {
    const at = (directory: string) => ({ directory }) as unknown as SessionInfo["location"]
    const canonical = new Map<string, string>([
      ["proj_new", "E:\\my-craft-demo"],
      ["proj_old", "e:/my-craft-demo/"],
      ["proj_other", "E:\\another-repo"],
      ["global", "/"],
    ])
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000, projectID: "proj_new", location: at("E:\\my-craft-demo") }),
        makeSession("ses_wt_old", {
          parentID: "ses_root",
          created: 2_000,
          projectID: "proj_old",
          location: at("C:\\Users\\user\\.local\\share\\opencode\\worktree\\a00b78\\focus-revamp-spec"),
        }),
        makeSession("ses_other", {
          parentID: "ses_root",
          created: 2_100,
          projectID: "proj_other",
          location: at("E:\\another-repo"),
        }),
        makeSession("ses_global", {
          parentID: "ses_root",
          created: 2_200,
          projectID: "global",
          location: at("D:\\scratch"),
        }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      projectCanonicalOf: (id) => canonical.get(id),
      untitledLabel: "Untitled",
    })

    expect(graph.nodes.get("ses_wt_old")!.workspace).toMatchObject({
      kind: "worktree",
      label: "focus-revamp-spec",
      tone: 0,
    })
    expect(graph.nodes.get("ses_other")!.workspace).toMatchObject({ kind: "other", label: "another-repo", tone: 1 })
    expect(graph.nodes.get("ses_global")!.workspace).toMatchObject({ kind: "other", label: "scratch", tone: 2 })
    expect(graph.workspaces).toEqual([
      {
        directory: "C:\\Users\\user\\.local\\share\\opencode\\worktree\\a00b78\\focus-revamp-spec",
        label: "focus-revamp-spec",
        kind: "worktree",
        tone: 0,
        count: 1,
      },
      { directory: "E:\\another-repo", label: "another-repo", kind: "other", tone: 1, count: 1 },
      { directory: "D:\\scratch", label: "scratch", kind: "other", tone: 2, count: 1 },
    ])
  })

  test("computes global and nested token shares over the full tree and keeps them stable under the running filter", () => {
    const tokensOf = (k: number) => ({ input: k * 1_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
    const sessions = [
      makeSession("ses_root", { created: 1_000, tokens: tokensOf(30) }),
      makeSession("ses_a", { parentID: "ses_root", created: 2_000, tokens: tokensOf(10) }),
      makeSession("ses_b", { parentID: "ses_root", created: 2_100, tokens: tokensOf(30) }),
      makeSession("ses_c", { parentID: "ses_a", created: 3_000, tokens: tokensOf(20) }),
      makeSession("ses_d", { parentID: "ses_a", created: 3_100, tokens: tokensOf(40) }),
    ]

    const full = buildTopology({
      currentSessionID: "ses_root",
      sessions,
      statusOf: (id) => (id === "ses_c" ? "running" : "idle"),
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })

    expect(full.stats.totalTokens).toBe(130_000)
    expect(full.nodes.get("ses_root")?.subtreeTokens).toBe(130_000)
    expect(full.nodes.get("ses_a")?.subtreeTokens).toBe(70_000)
    expect(full.nodes.get("ses_b")?.subtreeTokens).toBe(30_000)
    expect(full.nodes.get("ses_c")?.subtreeTokens).toBe(20_000)
    expect(full.nodes.get("ses_d")?.subtreeTokens).toBe(40_000)

    const global = tokenShares(full, "global")
    expect(global.get("ses_root")).toEqual({ numerator: 30_000, denominator: 130_000, percent: 23 })
    expect(global.get("ses_a")).toEqual({ numerator: 10_000, denominator: 130_000, percent: 8 })
    expect(global.get("ses_b")).toEqual({ numerator: 30_000, denominator: 130_000, percent: 23 })
    expect(global.get("ses_c")).toEqual({ numerator: 20_000, denominator: 130_000, percent: 15 })
    expect(global.get("ses_d")).toEqual({ numerator: 40_000, denominator: 130_000, percent: 31 })

    const nested = tokenShares(full, "nested")
    expect(nested.get("ses_root")).toBeUndefined()
    expect(nested.get("ses_a")).toEqual({ numerator: 70_000, denominator: 130_000, percent: 54 })
    expect(nested.get("ses_b")).toEqual({ numerator: 30_000, denominator: 130_000, percent: 23 })
    expect(nested.get("ses_c")).toEqual({ numerator: 20_000, denominator: 70_000, percent: 29 })
    expect(nested.get("ses_d")).toEqual({ numerator: 40_000, denominator: 70_000, percent: 57 })

    // Filtering to running sessions hides B and D, but must not change any remaining node's share.
    const filtered = filterTopology(full, "running")
    expect(filtered.orderedNodeIDs).toEqual(["ses_root", "ses_a", "ses_c"])
    for (const mode of ["global", "nested"] as const) {
      const fullShares = tokenShares(full, mode)
      const filteredShares = tokenShares(filtered, mode)
      for (const id of filtered.orderedNodeIDs) {
        expect(filteredShares.get(id)).toEqual(fullShares.get(id))
      }
    }
  })

  test("omits token shares when denominator is zero or missing and never produces NaN or Infinity", () => {
    const zero = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const emptyGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000, tokens: zero }),
        makeSession("ses_child", { parentID: "ses_root", created: 2_000, tokens: zero }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    expect(tokenShares(emptyGraph, "global").size).toBe(0)
    expect(tokenShares(emptyGraph, "nested").size).toBe(0)

    // A zero-token subtree beside an active sibling has a zero parent denominator in nested mode -> omitted.
    const partial = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", {
          created: 1_000,
          tokens: { input: 100_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
        makeSession("ses_empty_parent", { parentID: "ses_root", created: 2_000, tokens: zero }),
        makeSession("ses_empty_grand", { parentID: "ses_empty_parent", created: 3_000, tokens: zero }),
        makeSession("ses_tiny", {
          parentID: "ses_root",
          created: 2_100,
          tokens: { input: 100, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    expect(tokenShares(partial, "global").get("ses_empty_parent")).toBeUndefined()
    expect(tokenShares(partial, "nested").get("ses_empty_parent")).toBeUndefined()
    expect(tokenShares(partial, "nested").get("ses_empty_grand")).toBeUndefined()
    // Positive numerator with a much larger positive denominator validly rounds to 0%.
    expect(tokenShares(partial, "global").get("ses_tiny")).toEqual({
      numerator: 100,
      denominator: 100_100,
      percent: 0,
    })

    // Unloaded parent placeholder -> missing denominator -> omitted in both modes (never a bogus 100%).
    const detached = buildTopology({
      currentSessionID: "ses_child",
      sessions: [
        makeSession("ses_child", {
          parentID: "ses_missing_root",
          created: 2_000,
          tokens: { input: 5_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    expect(tokenShares(detached, "global").get("ses_child")).toBeUndefined()
    expect(tokenShares(detached, "nested").get("ses_child")).toBeUndefined()
  })

  test("derives actual, reference, plan, and none billing kinds and separates actual/reference totals", () => {
    const tokens = { input: 1_000_000, output: 200_000, reasoning: 300_000, cache: { read: 500_000, write: 100_000 } }
    const zero = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const refPrice = { input: 1, output: 4, cacheRead: 0.2, cacheWrite: 0.5 }
    // 1M * $1 + (0.2M + 0.3M) * $4 + 0.5M * $0.2 + 0.1M * $0.5 = 1 + 2 + 0.1 + 0.05 = 3.15
    expect(resolveCost({ officialCost: 0.067, tokens, price: refPrice })).toEqual({ kind: "actual", amount: 0.067 })
    expect(resolveCost({ officialCost: 0.0001, tokens: zero, price: refPrice })).toEqual({
      kind: "actual",
      amount: 0.0001,
    })
    const refResult = resolveCost({ officialCost: 0, tokens, price: refPrice })
    expect(refResult.kind).toBe("reference")
    expect(refResult.amount).toBeCloseTo(3.15, 6)
    expect(resolveCost({ officialCost: 0, tokens, price: undefined })).toEqual({ kind: "plan", amount: 0 })
    expect(resolveCost({ officialCost: 0, tokens: zero, price: refPrice })).toEqual({ kind: "none", amount: 0 })
    expect(resolveCost({ officialCost: Number.NaN, tokens, price: undefined })).toEqual({ kind: "plan", amount: 0 })
    expect(resolveCost({ officialCost: -1, tokens: zero, price: undefined })).toEqual({ kind: "none", amount: 0 })

    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", {
          created: 1_000,
          cost: 0.067,
          model: { providerID: "anthropic", id: "claude-sonnet-4" },
          tokens,
        }),
        makeSession("ses_ref", {
          parentID: "ses_root",
          created: 1_500,
          cost: 0,
          model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
          tokens,
        }),
        makeSession("ses_plan", {
          parentID: "ses_root",
          created: 2_000,
          cost: 0,
          model: { providerID: "opencode-go", id: "free-plan" },
          tokens,
        }),
        makeSession("ses_empty", {
          parentID: "ses_root",
          created: 3_000,
          cost: 0,
          model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
          tokens: zero,
        }),
        makeSession("ses_metered", {
          parentID: "ses_root",
          created: 4_000,
          cost: 0.133,
          model: { providerID: "zhipuai-coding-plan", id: "glm-5.4" },
          tokens,
        }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      priceOf: (model) =>
        model.providerID === "zhipuai-coding-plan" && model.modelID === "glm-5.4" ? refPrice : undefined,
      untitledLabel: "Untitled",
    })

    expect(graph.nodes.get("ses_root")?.billing).toBe("actual")
    expect(graph.nodes.get("ses_ref")?.billing).toBe("reference")
    expect(graph.nodes.get("ses_ref")?.cost).toBeCloseTo(3.15, 6)
    expect(graph.nodes.get("ses_plan")?.billing).toBe("plan")
    expect(graph.nodes.get("ses_empty")?.billing).toBe("none")
    // Official cost > 0 wins over a configured reference price, never double-counted.
    expect(graph.nodes.get("ses_metered")?.billing).toBe("actual")
    expect(graph.nodes.get("ses_metered")?.cost).toBeCloseTo(0.133, 6)
    expect(graph.stats.actualCost).toBeCloseTo(0.2, 5)
    expect(graph.stats.referenceCost).toBeCloseTo(3.15, 5)
  })

  test("computeZoomTransform keeps a top-left tree on screen across repeated toolbar zoom-in clicks", () => {
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000 }),
        makeSession("ses_child", { parentID: "ses_root", created: 2_000 }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const layout = layoutTopology(graph, "lr")
    const viewport = { width: 1200, height: 700 }
    let view = computeFitTransform(layout, viewport, "top-left", { minZoom: 0.35, maxZoom: 1, pad: 28 })

    // Repeated toolbar zoom-in clicks without a pointer anchor must keep the tree anchored at top-left, never sliding it off-screen.
    for (let step = 0; step < 4; step++) {
      view = computeZoomTransform({
        layout,
        viewport,
        current: view,
        align: "top-left",
        factor: 1.2,
      })
      const minX = Math.min(...layout.nodes.map((n) => view.x + n.x * view.zoom))
      const minY = Math.min(...layout.nodes.map((n) => view.y + n.y * view.zoom))
      const maxX = Math.max(...layout.nodes.map((n) => view.x + (n.x + n.width) * view.zoom))
      const maxY = Math.max(...layout.nodes.map((n) => view.y + (n.y + n.height) * view.zoom))
      expect(minX).toBeGreaterThanOrEqual(27.5)
      expect(minY).toBeGreaterThanOrEqual(27.5)
      expect(maxX).toBeGreaterThan(0)
      expect(maxY).toBeGreaterThan(0)
    }

    // Wheel zoom with an explicit pointer anchor keeps the anchored point fixed on screen.
    const anchor = { x: 400, y: 180 }
    const stageX = (anchor.x - view.x) / view.zoom
    const stageY = (anchor.y - view.y) / view.zoom
    const wheeled = computeZoomTransform({
      layout,
      viewport,
      current: view,
      align: "top-left",
      factor: 1 / 1.2,
      anchor,
    })
    expect(wheeled.x + stageX * wheeled.zoom).toBeCloseTo(anchor.x, 5)
    expect(wheeled.y + stageY * wheeled.zoom).toBeCloseTo(anchor.y, 5)
  })

  test("formatClock keeps the fixed HH:mm:ss clock without a locale and formats with one when given", () => {
    // Built from local-time components, so the padded fallback is deterministic in any timezone.
    const ts = new Date(2026, 0, 2, 15, 4, 5).getTime()
    expect(formatClock(ts)).toBe("15:04:05")
    expect(formatClock(Number.NaN)).toBe("—")

    // An afternoon instant, so a 12-hour locale ("3:04:05 PM") differs from the 24-hour fallback ("15:04:05").
    const formatted = formatClock(ts, "en-US")
    expect(formatted).toMatch(/3:04:05\s*PM/i)
    expect(formatted).not.toBe(formatClock(ts))
  })

  test("nodeDurationMs derives the shown duration from timestamps and a live now, never from the graph build", () => {
    // A running node counts from its start to `now`, clamped at zero for a clock behind the start.
    const running = { status: "running" as const, startedAt: 1_000, endedAt: undefined, durationMs: undefined }
    expect(nodeDurationMs(running, 5_000)).toBe(4_000)
    expect(nodeDurationMs(running, 500)).toBe(0)

    // A finished node runs from its start to its end.
    expect(nodeDurationMs({ status: "succeeded", startedAt: 1_000, endedAt: 3_500, durationMs: undefined }, 9_000)).toBe(
      2_500,
    )

    // Nothing to show: no start at all, or an end that never moved past the start.
    expect(nodeDurationMs({ status: "idle", startedAt: undefined, endedAt: undefined, durationMs: undefined }, 9_000)).toBeUndefined()
    expect(nodeDurationMs({ status: "idle", startedAt: 1_000, endedAt: undefined, durationMs: undefined }, 9_000)).toBeUndefined()

    // An explicit duration overrides the timestamps.
    expect(nodeDurationMs({ status: "succeeded", startedAt: 1_000, endedAt: 3_500, durationMs: 750 }, 9_000)).toBe(750)

    // buildTopology records timestamps only: a running node carries no end and no duration, so one graph serves
    // every tick and the UI derives the elapsed time per render.
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [makeSession("ses_root", { created: 1_000 })],
      statusOf: () => "running",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const node = graph.nodes.get("ses_root")!
    expect(node.startedAt).toBe(1_000)
    expect(node.endedAt).toBeUndefined()
    expect(node.durationMs).toBeUndefined()
    expect(nodeDurationMs(node, 4_000)).toBe(3_000)
    expect(nodeDurationMs(node, 6_000)).toBe(5_000)

    // A finished session records its end, and its duration stops following the clock.
    const doneGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [makeSession("ses_root", { created: 1_000 })],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const done = doneGraph.nodes.get("ses_root")!
    expect(done.startedAt).toBe(1_000)
    expect(done.endedAt).toBe(1_500)
    expect(nodeDurationMs(done, 99_000)).toBe(500)
  })

  test("computeFocusTransform centers one node at the viewport middle and refuses what it cannot focus", () => {
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000 }),
        makeSession("ses_child", { parentID: "ses_root", created: 2_000 }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const lay = layoutTopology(graph, "lr")
    const viewport = { width: 1_000, height: 700 }

    const child = lay.nodeById.get("ses_child")!
    const focused = computeFocusTransform(lay, viewport, "ses_child", 0.8)
    expect(focused).toBeDefined()
    expect(focused!.zoom).toBe(0.8)
    // The node's center lands exactly on the viewport center.
    expect((child.x + child.width / 2) * focused!.zoom + focused!.x).toBeCloseTo(viewport.width / 2, 5)
    expect((child.y + child.height / 2) * focused!.zoom + focused!.y).toBeCloseTo(viewport.height / 2, 5)
    expect(focused).toEqual({
      x: viewport.width / 2 - (child.x + child.width / 2) * 0.8,
      y: viewport.height / 2 - (child.y + child.height / 2) * 0.8,
      zoom: 0.8,
    })

    // A node outside the layout, or a viewport without size, keeps the caller's current view.
    expect(computeFocusTransform(lay, viewport, "ses_missing", 1)).toBeUndefined()
    expect(computeFocusTransform(lay, { width: 0, height: 0 }, "ses_child", 1)).toBeUndefined()
  })
})

import { describe, expect, test } from "bun:test"
import type { SessionInfo, SessionMessageInfo } from "@opencode/client/promise"
import { resolveCost } from "@opencode/plugin/gui"
import {
  buildTopology,
  directoryLabel,
  discoverMentionedChildIDs,
  discoverMentionedPeerIDs,
  extractParentCommunications,
  extractPeerCommunications,
  filterTopology,
  findRootSessionID,
  formatClock,
  formatVariant,
  MAX_PEER_MAINS,
  nodeDurationMs,
  normalizeDirectory,
  peerKindOfToolName,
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

function expectNoOverlap(
  nodes: readonly {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }[],
): void {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i]!
      const b = nodes[j]!
      const separated =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y
      expect(separated).toBe(true)
    }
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

/** An assistant message carrying one arbitrary tool call, including peer spawn/message heuristics. */
function toolMessage(
  msgID: string,
  toolID: string,
  name: string,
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
          content: [{ type: "text" as const, text: opts.text ?? "Done." }],
          metadata: opts.metadata,
        }
      : status === "running"
        ? { status: "running" as const, input, metadata: opts.metadata }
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
        name,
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

  test("discovers mentioned child session IDs and lays out the graph without overlap", () => {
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

    const lay = layoutTopology(graph)
    expect(lay.nodes.length).toBe(4)
    expect(lay.edges.length).toBe(3)
    expectNoOverlap(lay.nodes)
  })

  test("lays out a two-storey graph: main agents on top and each main's subagents in its own execution column", () => {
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

    const lay = layoutTopology(graph)
    const rootItem = lay.nodeById.get("ses_root")!
    const positionedChildren = children.map((c) => lay.nodeById.get(c.id)!)
    expect(lay.bands.map((band) => band.kind)).toEqual(["collaboration", "execution"])
    expect(rootItem.y + rootItem.height).toBeLessThanOrEqual(lay.bands[1]!.y)
    // Captions align with the first column, and the hierarchy spine stays in the left gutter clear of them.
    expect(lay.bands[0]!.labelX).toBe(rootItem.x)
    expect(lay.bands[1]!.labelX).toBe(rootItem.x)
    expect(lay.edges[0]!.labelX).toBeLessThan(lay.bands[1]!.labelX)
    expect(lay.edges[0]!.labelX - lay.bands[1]!.x).toBeGreaterThanOrEqual(64)

    // Children stack vertically in the single main agent's column, indented one level to the right.
    for (const child of positionedChildren) {
      expect(child.x).toBe(positionedChildren[0]!.x)
      expect(child.x).toBeGreaterThan(rootItem.x)
      expect(child.y).toBeGreaterThan(rootItem.y + rootItem.height)
      expect(child.y).toBeGreaterThanOrEqual(lay.bands[1]!.y)
    }
    for (let i = 1; i < positionedChildren.length; i++) {
      expect(positionedChildren[i]!.y).toBeGreaterThan(positionedChildren[i - 1]!.y + positionedChildren[i - 1]!.height)
    }
    expectNoOverlap(lay.nodes)
    expect(lay.edges.length).toBe(7)
    for (const edge of lay.edges) {
      expect(edge.path.includes(" C ")).toBe(false)
      expect(edge.path.includes(" L ")).toBe(true)
    }

    // A grandchild sits deeper in the same column, indented further and stacked below the first-level rows.
    const grandchild = makeSession("ses_g1", { parentID: "ses_c1", created: 300 })
    const deepGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, ...children, grandchild],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const deepLayout = layoutTopology(deepGraph)
    const c1Item = deepLayout.nodeById.get("ses_c1")!
    const g1Item = deepLayout.nodeById.get("ses_g1")!
    expect(g1Item.x).toBeGreaterThan(c1Item.x)
    expect(g1Item.y).toBeGreaterThan(positionedChildren[6]!.y)
    expectNoOverlap(deepLayout.nodes)
  })

  test("top-left anchors the framed stage to the top-left margin and center centers the two-storey layout", () => {
    const viewport = { width: 1_200, height: 800 }

    const framedScreenBounds = (
      layout: ReturnType<typeof layoutTopology>,
      transform: ReturnType<typeof computeFitTransform>,
    ) => {
      const xs = [
        ...layout.nodes.flatMap((node) => [node.x, node.x + node.width]),
        ...layout.bands.flatMap((band) => [band.x, band.x + band.width]),
      ]
      const ys = [
        ...layout.nodes.flatMap((node) => [node.y, node.y + node.height]),
        ...layout.bands.flatMap((band) => [band.y, band.y + band.height]),
      ]
      return {
        minX: Math.min(...xs) * transform.zoom + transform.x,
        maxX: Math.max(...xs) * transform.zoom + transform.x,
        minY: Math.min(...ys) * transform.zoom + transform.y,
        maxY: Math.max(...ys) * transform.zoom + transform.y,
      }
    }

    const soloGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [makeSession("ses_root", { created: 1_000 })],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const soloLayout = layoutTopology(soloGraph)
    const soloTopLeft = framedScreenBounds(soloLayout, computeFitTransform(soloLayout, viewport, "top-left"))
    expect(soloTopLeft.minX).toBe(28)
    expect(soloTopLeft.minY).toBe(28)

    const soloCenter = framedScreenBounds(soloLayout, computeFitTransform(soloLayout, viewport, "center"))
    expect((soloCenter.minX + soloCenter.maxX) / 2).toBe(viewport.width / 2)
    expect((soloCenter.minY + soloCenter.maxY) / 2).toBe(viewport.height / 2)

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
    const pairLayout = layoutTopology(pairGraph)
    const pairFit = framedScreenBounds(pairLayout, computeFitTransform(pairLayout, viewport, "top-left"))
    expect(pairFit.minX).toBe(28)
    expect(pairFit.minY).toBe(28)
    expect(pairLayout.nodeById.get("ses_c1")!.y).toBeGreaterThan(pairLayout.nodeById.get("ses_root")!.y)
    expectNoOverlap(pairLayout.nodes)

    const multiGraph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [
        makeSession("ses_root", { created: 1_000 }),
        makeSession("ses_c1", { parentID: "ses_root", created: 2_000 }),
        makeSession("ses_c2", { parentID: "ses_root", created: 2_100 }),
        makeSession("ses_g1", { parentID: "ses_c2", created: 3_000 }),
      ],
      statusOf: () => "idle",
      messagesOf: () => [],
      untitledLabel: "Untitled",
    })
    const multiLayout = layoutTopology(multiGraph)
    const multiFit = framedScreenBounds(multiLayout, computeFitTransform(multiLayout, viewport, "top-left"))
    expect(multiFit.minX).toBe(28)
    expect(multiFit.minY).toBe(28)
    expect(multiLayout.nodeById.get("ses_g1")!.x).toBeGreaterThan(multiLayout.nodeById.get("ses_c2")!.x)
    expectNoOverlap(multiLayout.nodes)
  })

  test("extracts spawn/message peer events and groups them into per-pair spawn and message edges", () => {
    expect(peerKindOfToolName("session_create")).toBe("spawn")
    expect(peerKindOfToolName("spawn")).toBe("spawn")
    expect(peerKindOfToolName("spawn_session")).toBe("spawn")
    expect(peerKindOfToolName("spawnAgent")).toBe("spawn")
    expect(peerKindOfToolName("send_message")).toBe("message")
    expect(peerKindOfToolName("sessionMessage")).toBe("message")
    expect(peerKindOfToolName("subagent")).toBeUndefined()
    expect(peerKindOfToolName("create_goal")).toBeUndefined()
    expect(peerKindOfToolName("read_file")).toBeUndefined()

    const root = makeSession("ses_root", { created: 1_000, title: "Main root" })
    const peer = makeSession("ses_peer", { created: 2_000, title: "Main peer" })
    const peerChild = makeSession("ses_peer_child", { parentID: "ses_peer", created: 2_500 })
    const rootChild = makeSession("ses_root_child", { parentID: "ses_root", created: 1_500 })
    const rootMessages: SessionMessageInfo[] = [
      toolMessage("m1", "t1", "session_create", 2_000, { description: "Spawn peer", prompt: "Build UI" }, {
        metadata: { sessionID: "ses_peer" },
      }),
      toolMessage("m2", "t2", "send_message", 3_000, {
        sessionID: "ses_peer",
        message: "Sync schema",
        description: "Sync schema",
      }),
      // A message tool pointing at a hierarchy child is ignored as a peer event.
      toolMessage("m3", "t3", "send_message", 3_500, { sessionID: "ses_root_child", message: "child" }),
      // A self-reference is ignored too.
      toolMessage("m4", "t4", "send_message", 3_600, { sessionID: "ses_root", message: "self" }),
    ]
    const peerMessages: SessionMessageInfo[] = [
      toolMessage("p1", "pt1", "send_message", 4_000, {
        sessionID: "ses_root",
        message: "Schema synced",
        description: "Reply",
      }),
      subagentToolMessage("p2", "pt2", 2_400, { agent: "explore" }, { metadata: { sessionID: "ses_peer_child" } }),
    ]

    expect(discoverMentionedPeerIDs(rootMessages, "ses_root").sort()).toEqual(["ses_peer", "ses_root_child"])
    const extracted = extractPeerCommunications("ses_root", rootMessages)
    expect(extracted.map((event) => [event.kind, event.toID])).toEqual([
      ["spawn", "ses_peer"],
      ["message", "ses_peer"],
      ["message", "ses_root_child"],
    ])

    const messages = new Map<string, SessionMessageInfo[]>([
      ["ses_root", rootMessages],
      ["ses_peer", peerMessages],
    ])
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, peer, peerChild, rootChild],
      statusOf: () => "idle",
      messagesOf: (id) => messages.get(id) ?? [],
      untitledLabel: "Untitled",
    })

    expect(graph.mainIDs).toEqual(["ses_root", "ses_peer"])
    expect(graph.nodes.get("ses_root")).toMatchObject({ isMain: true, mainID: "ses_root", isRoot: true })
    expect(graph.nodes.get("ses_peer")).toMatchObject({ isMain: true, mainID: "ses_peer", isRoot: false })
    expect(graph.nodes.get("ses_peer_child")).toMatchObject({ isMain: false, mainID: "ses_peer", parentID: "ses_peer" })
    expect(graph.edges.map((edge) => edge.id).sort()).toEqual(["ses_peer->ses_peer_child", "ses_root->ses_root_child"])

    expect(graph.peerPairs.length).toBe(1)
    const pair = graph.peerPairs[0]!
    expect(pair.spawnCount).toBe(1)
    expect(pair.messageCount).toBe(2)
    expect(pair.events.map((event) => event.kind)).toEqual(["spawn", "message", "message"])
    expect(pair.spawnEdge).toMatchObject({ fromID: "ses_root", toID: "ses_peer", count: 1, bidirectional: false })
    expect(pair.messageEdge).toMatchObject({ fromID: "ses_peer", toID: "ses_root", count: 2, bidirectional: true })
    expect(graph.peerEvents.length).toBe(3)
    expect(graph.peerById.get(`${pair.id}:spawn`)).toBe(pair.spawnEdge!)
    expect(graph.peerById.get(`${pair.id}:message`)).toBe(pair.messageEdge!)
    expect(graph.pairById.get(pair.id)).toBe(pair)

    // Under the running filter, peer edges survive only while both main endpoints remain on screen.
    const filtered = filterTopology(graph, "running")
    expect(filtered.nodes.size).toBe(0)
    expect(filtered.mainIDs).toEqual([])
    expect(filtered.peers).toEqual([])
    expect(filtered.peerEvents).toEqual([])

    // Discovery is bounded so an unexpectedly large collaboration network cannot explode the graph.
    const many = Array.from({ length: MAX_PEER_MAINS + 4 }, (_, index) => makeSession(`ses_p${index}`, { created: 3_000 + index }))
    const manyMessages = many.map((item, index) =>
      toolMessage(`mm${index}`, `mt${index}`, "session_create", 3_100 + index, {}, { metadata: { sessionID: item.id } }),
    )
    const capped = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, ...many],
      statusOf: () => "idle",
      messagesOf: (id) => (id === "ses_root" ? manyMessages : []),
      untitledLabel: "Untitled",
    })
    expect(capped.mainIDs.length).toBe(MAX_PEER_MAINS)
  })

  test("focus mode prunes only the bottom layer and long peer relations route through lanes above the main cards", () => {
    const root = makeSession("ses_root", { created: 1_000, title: "Root main" })
    const peerA = makeSession("ses_peer_a", { created: 2_000, title: "Peer A" })
    const peerB = makeSession("ses_peer_b", { created: 3_000, title: "Peer B" })
    const rootChild = makeSession("ses_root_child", { parentID: "ses_root", created: 1_200 })
    const aChild = makeSession("ses_peer_a_child", { parentID: "ses_peer_a", created: 2_200 })
    const bChild = makeSession("ses_peer_b_child", { parentID: "ses_peer_b", created: 3_200 })
    const messages = new Map<string, SessionMessageInfo[]>([
      [
        "ses_root",
        [
          toolMessage("m1", "t1", "session_create", 2_000, { description: "Open A" }, {
            metadata: { sessionID: "ses_peer_a" },
          }),
          toolMessage("m2", "t2", "send_message", 3_100, { sessionID: "ses_peer_b", message: "Hello B" }),
        ],
      ],
    ])
    const graph = buildTopology({
      currentSessionID: "ses_root",
      sessions: [root, peerA, peerB, rootChild, aChild, bChild],
      statusOf: () => "idle",
      messagesOf: (id) => messages.get(id) ?? [],
      untitledLabel: "Untitled",
    })
    expect(graph.mainIDs).toEqual(["ses_root", "ses_peer_a", "ses_peer_b"])

    const full = layoutTopology(graph)
    const mainRoot = full.nodeById.get("ses_root")!
    const mainA = full.nodeById.get("ses_peer_a")!
    const mainB = full.nodeById.get("ses_peer_b")!
    expect(mainRoot.y).toBe(mainA.y)
    expect(mainA.y).toBe(mainB.y)
    expect(mainRoot.x).toBeLessThan(mainA.x)
    expect(mainA.x).toBeLessThan(mainB.x)
    for (const childID of ["ses_root_child", "ses_peer_a_child", "ses_peer_b_child"]) {
      const child = full.nodeById.get(childID)!
      expect(child.y).toBeGreaterThan(mainRoot.y)
      expect(child.x).toBeGreaterThan(mainRoot.x)
    }
    expect(full.nodeById.get("ses_peer_a_child")!.x).toBeGreaterThan(
      full.nodeById.get("ses_root_child")!.x,
    )
    expect(full.nodeById.get("ses_peer_b_child")!.x).toBeGreaterThan(
      full.nodeById.get("ses_peer_a_child")!.x,
    )
    expectNoOverlap(full.nodes)

    expect(full.peerEdges.length).toBe(2)
    const spawnEdge = full.peerEdges.find((item) => item.edge.kind === "spawn")!
    const messageEdge = full.peerEdges.find((item) => item.edge.kind === "message")!
    // The adjacent spawn edge sits between the main cards; the non-adjacent message edge takes a lane above them.
    expect(spawnEdge.labelY).toBeGreaterThan(mainRoot.y)
    expect(spawnEdge.labelY).toBeLessThan(mainRoot.y + mainRoot.height)
    expect(messageEdge.labelY).toBeLessThan(mainRoot.y)
    expect(messageEdge.path.includes(" C ")).toBe(false)
    expect(messageEdge.path.includes(" L ")).toBe(true)

    const focusedRoot = layoutTopology(graph, { focusMainID: "ses_root" })
    expect(focusedRoot.nodeById.has("ses_root")).toBe(true)
    expect(focusedRoot.nodeById.has("ses_peer_a")).toBe(true)
    expect(focusedRoot.nodeById.has("ses_peer_b")).toBe(true)
    expect(focusedRoot.nodeById.has("ses_root_child")).toBe(true)
    expect(focusedRoot.nodeById.has("ses_peer_a_child")).toBe(false)
    expect(focusedRoot.nodeById.has("ses_peer_b_child")).toBe(false)
    expect(focusedRoot.nodeById.get("ses_peer_a")!.x).toBe(mainA.x)
    expect(focusedRoot.nodeById.get("ses_peer_b")!.x).toBe(mainB.x)

    const focusedA = layoutTopology(graph, { focusMainID: "ses_peer_a" })
    expect(focusedA.nodeById.has("ses_peer_a_child")).toBe(true)
    expect(focusedA.nodeById.has("ses_root_child")).toBe(false)
    expect(focusedA.nodeById.has("ses_peer_b_child")).toBe(false)
    expectNoOverlap(focusedA.nodes)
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
    const layout = layoutTopology(graph)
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
    const lay = layoutTopology(graph)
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

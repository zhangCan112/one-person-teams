import { describe, expect, test } from "bun:test"
import {
  mapDiagramElements,
  mermaidBlocks,
  type DiagramElementSpec,
  type DiagramMappingInput,
  type MermaidBlock,
} from "./mermaid-source"

function block(source: string): MermaidBlock {
  return { source, lines: source.split("\n") }
}

function spec(
  role: DiagramElementSpec["role"],
  id: string,
  label = "",
  classes: readonly string[] = [],
  ordinal = 0,
): DiagramElementSpec {
  return { role, id, label, classes, ordinal }
}

function map(
  source: string,
  diagramType: string,
  specs: readonly DiagramElementSpec[],
  nodeLabels: [string, string][] = [],
  edgeLabels: [string, string][] = [],
) {
  const input: DiagramMappingInput = {
    diagramType,
    specs,
    nodeLabels: new Map(nodeLabels),
    edgeLabels: new Map(edgeLabels),
  }
  return mapDiagramElements(block(source), input)
}

describe("mermaidBlocks", () => {
  test("matches the server block and line conventions", () => {
    const content = "Intro\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```"
    expect(mermaidBlocks(content)).toEqual([
      { source: "flowchart LR\n  A --> B", lines: ["flowchart LR", "  A --> B"] },
      { source: "sequenceDiagram\n  A->>B: hi", lines: ["sequenceDiagram", "  A->>B: hi"] },
    ])
  })
})

describe("flowchart mapping", () => {
  const source = [
    "flowchart TD",
    "    %% comment line",
    "    subgraph core[核心系统]",
    "        api_gateway[API 网关] -->|鉴权| auth_service",
    "        auth_service --> db_main[(主库)]",
    "    end",
    '    client_web["网页端"] --> api_gateway --> worker_1',
    "    worker_1 -.-> queue[(消息队列)]",
    "    api_gateway -->|失败| alert[告警]",
    "    api_gateway -->|重试| alert",
  ].join("\n")

  const specs = [
    spec("node", "api_gateway", "API 网关"),
    spec("node", "auth_service", "auth_service"),
    spec("node", "db_main", "主库"),
    spec("node", "client_web", "网页端"),
    spec("node", "worker_1", "worker_1"),
    spec("node", "queue", "消息队列"),
    spec("node", "alert", "告警"),
    spec("group", "core", "核心系统"),
    spec("edge", "L_api_gateway_auth_service_0", "", [], 0),
    spec("edge", "L_auth_service_db_main_0", "", [], 1),
    spec("edge", "L_client_web_api_gateway_0", "", [], 2),
    spec("edge", "L_api_gateway_worker_1_0", "", [], 3),
    spec("edge", "L_worker_1_queue_0", "", [], 4),
    spec("edge", "L_api_gateway_alert_0", "", [], 5),
    spec("edge", "L_api_gateway_alert_2", "", [], 6),
    spec("edge-label", "L_api_gateway_auth_service_0", "鉴权", [], 0),
    spec("edge-label", "L_api_gateway_alert_0", "失败", [], 1),
    spec("edge-label", "L_api_gateway_alert_2", "重试", [], 2),
  ]
  const nodeLabels: [string, string][] = specs
    .filter((item) => item.role === "node")
    .map((item) => [item.id, item.label])
  const edgeLabels: [string, string][] = specs
    .filter((item) => item.role === "edge-label")
    .map((item) => [item.id, item.label])
  const targets = map(source, "flowchart", specs, nodeLabels, edgeLabels)

  test("maps nodes and subgraphs to the lines defining or first mentioning them", () => {
    const lines = Object.fromEntries(specs.map((item, index) => [`${item.role}:${item.id}`, targets[index]?.line]))
    expect(lines).toMatchObject({
      "node:api_gateway": 4,
      "node:auth_service": 4,
      "node:db_main": 5,
      "node:client_web": 7,
      "node:worker_1": 7,
      "node:queue": 8,
      "node:alert": 9,
      "group:core": 3,
    })
  })

  test("maps edges including chains, underscored ids, and repeated pairs", () => {
    const lines = Object.fromEntries(
      specs
        .filter((item) => item.role === "edge")
        .map((item, index) => [item.id, targets[specs.indexOf(item)]?.line]),
    )
    expect(lines).toEqual({
      L_api_gateway_auth_service_0: 4,
      L_auth_service_db_main_0: 5,
      L_client_web_api_gateway_0: 7,
      L_api_gateway_worker_1_0: 7,
      L_worker_1_queue_0: 8,
      L_api_gateway_alert_0: 9,
      L_api_gateway_alert_2: 10,
    })
  })

  test("gives edges labels and identifiers, and shares the edge target with its label", () => {
    const edge = targets[8]!
    const label = targets[15]!
    expect(edge).toMatchObject({ line: 4, id: "L_api_gateway_auth_service_0", label: "鉴权", kind: "edge" })
    expect(label).toEqual(edge)
    expect(targets[13]).toMatchObject({ line: 9, label: "失败", kind: "edge" })
    expect(targets[14]).toMatchObject({ line: 10, label: "重试", kind: "edge" })
  })

  test("unlabeled edges fall back to endpoint labels and keep the source untouched", () => {
    const unlabeled = "flowchart LR\n  client_web[网页端] --> worker_1[worker_1]\n  worker_1 --> done"
    const original = block(unlabeled)
    const result = mapDiagramElements(original, {
      diagramType: "flowchart",
      specs: [
        spec("node", "client_web", "网页端"),
        spec("node", "worker_1", "worker_1"),
        spec("node", "done", "done"),
        spec("edge", "L_client_web_worker_1_0", "", [], 0),
        spec("edge", "L_worker_1_done_0", "", [], 1),
      ],
      nodeLabels: new Map([
        ["client_web", "网页端"],
        ["worker_1", "worker_1"],
        ["done", "done"],
      ]),
      edgeLabels: new Map(),
    })
    expect(result[3]).toMatchObject({ line: 2, label: "网页端 → worker_1", kind: "edge" })
    expect(result[4]).toMatchObject({ line: 3, label: "worker_1 → done", kind: "edge" })
    expect(original).toEqual(block(unlabeled))
  })

  test("handles & groups and semicolon-separated statements without shifting later edges", () => {
    const grouped = "flowchart LR\n  A & B --> C & D; E --> F\n  G --> H"
    const result = map(grouped, "flowchart", [
      spec("node", "A"),
      spec("node", "B"),
      spec("node", "C"),
      spec("node", "D"),
      spec("edge", "L_A_C_0", "", [], 0),
      spec("edge", "L_A_D_0", "", [], 1),
      spec("edge", "L_B_C_0", "", [], 2),
      spec("edge", "L_B_D_0", "", [], 3),
      spec("edge", "L_E_F_0", "", [], 4),
      spec("edge", "L_G_H_0", "", [], 5),
    ])
    expect(result.slice(4).map((item) => item.line)).toEqual([2, 2, 2, 2, 2, 3])
  })
})

describe("sequence mapping", () => {
  const source = [
    "sequenceDiagram",
    "    autonumber",
    "    participant U as 用户",
    "    participant P as Pinpoint",
    "    U->>+P: 打开评审",
    "    loop 逐点检查",
    "        P-->>-U: 显示要点",
    "        P->>P: 更新草稿",
    "    end",
    "    alt 有批注",
    "        U->>P: 提交反馈",
    "    else 无批注",
    "        U->>P: 取消",
    "    end",
    "    Note right of P: 清理表单",
  ].join("\n")
  const specs = [
    spec("node", "U", "用户", ["pele-node", "pele-actor", "pele-actor-participant"]),
    spec("node", "P", "Pinpoint", ["pele-node", "pele-actor", "pele-actor-participant"]),
    spec("node", "U", "用户", ["pele-node", "pele-actor", "pele-actor-footer"]),
    spec("node", "P", "Pinpoint", ["pele-node", "pele-actor", "pele-actor-footer"]),
    spec("lifeline", "U", "", [], 0),
    spec("lifeline", "P", "", [], 1),
    spec("activation", "P", "", [], 0),
    spec("edge", "i1", "", ["pele-edge", "pele-message"], 0),
    spec("edge", "i4", "", ["pele-edge", "pele-message"], 1),
    spec("edge", "i6", "", ["pele-edge", "pele-message"], 2),
    spec("edge", "i9", "", ["pele-edge", "pele-message"], 3),
    spec("edge", "i11", "", ["pele-edge", "pele-message"], 4),
    spec("edge-label", "i1", "打开评审", [], 0),
    spec("edge-label", "i4", "显示要点", [], 1),
    spec("edge-label", "i6", "更新草稿", [], 2),
    spec("edge-label", "i9", "提交反馈", [], 3),
    spec("edge-label", "i11", "取消", [], 4),
    spec("note", "i13", "清理表单", ["pele-note"]),
  ]
  const targets = map(
    source,
    "sequence",
    specs,
    [
      ["U", "用户"],
      ["P", "Pinpoint"],
    ],
    [
      ["i1", "打开评审"],
      ["i4", "显示要点"],
      ["i6", "更新草稿"],
      ["i9", "提交反馈"],
      ["i11", "取消"],
    ],
  )

  test("maps participants, lifelines, and activations to declarations", () => {
    expect(targets[0]).toMatchObject({ line: 3, id: "U", label: "用户", kind: "participant" })
    expect(targets[1]).toMatchObject({ line: 4, id: "P", label: "Pinpoint", kind: "participant" })
    expect(targets[2]).toMatchObject({ line: 3, id: "U", label: "用户", kind: "participant" })
    expect(targets[4]).toMatchObject({ line: 3, id: "U", label: "用户", kind: "participant" })
    expect(targets[5]).toMatchObject({ line: 4, id: "P", label: "Pinpoint", kind: "participant" })
    expect(targets[6]).toMatchObject({ line: 4, id: "P", label: "Pinpoint", kind: "participant" })
  })

  test("maps messages and notes by label and order across frames and activations", () => {
    expect(targets[7]).toMatchObject({ line: 5, id: "i1", label: "打开评审", kind: "message" })
    expect(targets[8]).toMatchObject({ line: 7, id: "i4", label: "显示要点", kind: "message" })
    expect(targets[9]).toMatchObject({ line: 8, id: "i6", label: "更新草稿", kind: "message" })
    expect(targets[10]).toMatchObject({ line: 11, id: "i9", label: "提交反馈", kind: "message" })
    expect(targets[11]).toMatchObject({ line: 13, id: "i11", label: "取消", kind: "message" })
    expect(targets[12]).toEqual(targets[7])
    expect(targets[16]).toEqual(targets[11])
    expect(targets[17]).toMatchObject({ line: 15, id: "i13", label: "清理表单", kind: "note" })
  })
})

describe("state, class, and ER mapping", () => {
  test("maps state transitions, composite states, and start/end markers", () => {
    const source = [
      "stateDiagram-v2",
      "    [*] --> Idle",
      "    Idle --> Loading : fetch",
      "    state Loading {",
      "        [*] --> Fetching",
      "        Fetching --> Parsing",
      "    }",
      "    Loading --> Done",
      "    Done --> [*]",
    ].join("\n")
    const specs = [
      spec("node", "root_start", "", ["pele-node", "pele-state-start"]),
      spec("node", "Idle", "Idle", ["pele-node", "pele-state"]),
      spec("node", "Done", "Done", ["pele-node", "pele-state"]),
      spec("node", "root_end", "", ["pele-node", "pele-state-end"]),
      spec("node", "Loading_start", "", ["pele-node", "pele-state-start"]),
      spec("node", "Fetching", "Fetching", ["pele-node", "pele-state"]),
      spec("node", "Parsing", "Parsing", ["pele-node", "pele-state"]),
      spec("group", "Loading", "Loading", ["pele-cluster", "pele-state-composite"]),
      spec("edge", "edge0", "", ["pele-edge", "pele-transition"], 0),
      spec("edge", "edge1", "", ["pele-edge", "pele-transition"], 1),
      spec("edge", "edge2", "", ["pele-edge", "pele-transition"], 2),
      spec("edge", "edge3", "", ["pele-edge", "pele-transition"], 3),
      spec("edge", "edge4", "", ["pele-edge", "pele-transition"], 4),
      spec("edge", "edge5", "", ["pele-edge", "pele-transition"], 5),
      spec("edge-label", "edge1", "fetch", [], 0),
    ]
    const targets = map(source, "state", specs, [], [["edge1", "fetch"]])
    expect(targets.slice(0, 8).map((item) => item.line)).toEqual([2, 2, 8, 9, 5, 5, 6, 4])
    expect(targets.slice(8, 14).map((item) => item.line)).toEqual([2, 3, 5, 6, 8, 9])
    expect(targets[14]).toMatchObject({ line: 3, label: "fetch", kind: "transition" })
  })

  test("maps class declarations and relations, preferring declaration lines", () => {
    const source = [
      "classDiagram",
      "    class Review {",
      "      +title string",
      "      +points Point[]",
      "    }",
      "    class Point {",
      "      +id string",
      "      +content string",
      "    }",
      "    Review --> Point",
    ].join("\n")
    const targets = map(
      source,
      "class",
      [
        spec("node", "Review", "Review", ["pele-node", "pele-class"]),
        spec("node", "Point", "Point", ["pele-node", "pele-class"]),
        spec("edge", "id_Review_Point_1", "", ["pele-edge", "pele-relation"], 0),
      ],
      [
        ["Review", "Review"],
        ["Point", "Point"],
      ],
    )
    expect(targets[0]).toMatchObject({ line: 2, id: "Review", label: "Review", kind: "class" })
    expect(targets[1]).toMatchObject({ line: 6, id: "Point", label: "Point", kind: "class" })
    expect(targets[2]).toMatchObject({ line: 10, id: "id_Review_Point_1", label: "Review → Point", kind: "relation" })
  })

  test("maps ER entities and identifying relationships", () => {
    const source = [
      "erDiagram",
      "    CUSTOMER ||--o{ ORDER : places",
      "    ORDER ||--|{ LINE_ITEM : contains",
      "    CUSTOMER {",
      "      string name",
      "      string email",
      "    }",
    ].join("\n")
    const targets = map(
      source,
      "er",
      [
        spec("node", "CUSTOMER", "CUSTOMER", ["pele-node", "pele-entity"]),
        spec("node", "ORDER", "ORDER", ["pele-node", "pele-entity"]),
        spec("node", "LINE_ITEM", "LINE_ITEM", ["pele-node", "pele-entity"]),
        spec("edge", "id_entity-CUSTOMER-0_entity-ORDER-1_0", "", ["pele-edge", "pele-er-identifying"], 0),
        spec("edge", "id_entity-ORDER-1_entity-LINE_ITEM-2_1", "", ["pele-edge", "pele-er-identifying"], 1),
        spec("edge-label", "id_entity-CUSTOMER-0_entity-ORDER-1_0", "places", [], 0),
        spec("edge-label", "id_entity-ORDER-1_entity-LINE_ITEM-2_1", "contains", [], 1),
      ],
      [],
      [
        ["id_entity-CUSTOMER-0_entity-ORDER-1_0", "places"],
        ["id_entity-ORDER-1_entity-LINE_ITEM-2_1", "contains"],
      ],
    )
    expect(targets[0]).toMatchObject({ line: 4, id: "CUSTOMER", label: "CUSTOMER", kind: "entity" })
    expect(targets[1]).toMatchObject({ line: 2, id: "ORDER", label: "ORDER", kind: "entity" })
    expect(targets[3]).toMatchObject({
      line: 2,
      id: "id_entity-CUSTOMER-0_entity-ORDER-1_0",
      label: "places",
      kind: "relationship",
    })
    expect(targets[4]).toMatchObject({
      line: 3,
      id: "id_entity-ORDER-1_entity-LINE_ITEM-2_1",
      label: "contains",
      kind: "relationship",
    })
    expect(targets[5]).toEqual(targets[3])
  })

  test("maps generic diagrams by id or label without guessing when neither exists", () => {
    const source = 'pie title 评审类型\n    "架构图" : 45\n    "时序图" : 35'
    const targets = map(source, "pie", [
      spec("legend", "架构图", "架构图", ["pele-legend-item"]),
      spec("legend", "未知项", "未知项", ["pele-legend-item"]),
    ])
    expect(targets[0]).toMatchObject({ line: 2, id: "架构图", label: "架构图", kind: "slice" })
    expect(targets[1]).toMatchObject({ id: "未知项", label: "未知项", kind: "slice" })
    expect(targets[1]?.line).toBeUndefined()
  })
})

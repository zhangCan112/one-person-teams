import { describe, expect, test } from "bun:test"
import type { ForkMemberRecord, InboxRecord } from "./types"
import { projectShadowCloneActivity, projectShadowCloneMembers } from "./workbench"

const fork: ForkMemberRecord = {
  childSessionID: "fork-1",
  rootSessionID: "root",
  forkOfSessionID: "root",
  boundaryMessageID: "msg_1",
  name: "frontend",
  depth: 1,
  executionGeneration: 1,
  createdAt: 100,
}

describe("shadow clone workbench projections", () => {
  test("projects explicit lead/fork members and official fresh subagent descendants without peer guessing", () => {
    const members = projectShadowCloneMembers({
      rootSessionID: "root",
      forks: [fork],
      sessions: [
        {
          id: "root",
          title: "Root task",
          location: { directory: "/repo" },
          time: { created: 1, updated: 5, busy: 5, idle: 4 },
        },
        {
          id: "fork-1",
          parentID: "root",
          fork: { sessionID: "root", boundary: { type: "before", messageID: "msg_1" } },
          title: "Fork conversation",
          location: { directory: "/repo" },
          model: { providerID: "provider", id: "model", variant: "high" },
          tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 1, write: 2 } },
          cost: 0.5,
          time: { created: 100, updated: 120 },
        },
        {
          id: "fresh-root",
          parentID: "root",
          title: "Fresh review",
          outcome: "succeeded",
          time: { created: 105, updated: 125 },
        },
        {
          id: "sub-1",
          parentID: "fork-1",
          title: "Fork child",
          outcome: "succeeded",
          time: { created: 110, updated: 130 },
        },
        { id: "unrelated", title: "Other root", time: { created: 2, updated: 2 } },
      ],
    })

    expect(members.map((member) => [member.sessionID, member.kind, member.parentSessionID])).toEqual([
      ["root", "lead", undefined],
      ["fork-1", "fork", "root"],
      ["fresh-root", "subagent", "root"],
      ["sub-1", "subagent", "fork-1"],
    ])
    expect(members[0]).toMatchObject({ name: "lead", status: "running" })
    expect(members[1]).toMatchObject({
      name: "frontend",
      forkOfSessionID: "root",
      boundaryMessageID: "msg_1",
      executionGeneration: 1,
      model: { providerID: "provider", id: "model", variant: "high" },
      tokens: 38,
      cost: 0.5,
      directory: "/repo",
    })
    expect(members[2]).toMatchObject({
      name: "Fresh review",
      outcome: "succeeded",
      status: "idle",
    })
    expect(members[3]).toMatchObject({
      name: "Fork child",
      outcome: "succeeded",
      status: "idle",
    })
  })

  test("builds a sorted activity feed from forks and inbox messages", () => {
    const inbox: InboxRecord = {
      revision: 1,
      updatedAt: 400,
      messages: [
        {
          id: "msg_a",
          rootSessionID: "root",
          targetSessionID: "root",
          senderSessionID: "fork-1",
          senderName: "frontend",
          kind: "completion",
          content: "Done with the work",
          createdAt: 400,
          deliveredAt: 410,
        },
      ],
    }
    const activity = projectShadowCloneActivity({
      members: [
        { sessionID: "root", name: "lead", kind: "lead", status: "idle" },
        { sessionID: "fork-1", name: "frontend", kind: "fork", status: "idle" },
      ],
      forks: [fork],
      inboxes: [{ targetSessionID: "root", inbox }],
      limit: 10,
    })

    expect(activity.map((item) => [item.kind, item.id])).toEqual([
      ["completion", "message:msg_a"],
      ["fork", "fork:fork-1"],
    ])
    expect(activity[0]).toMatchObject({
      actorSessionID: "fork-1",
      actorName: "frontend",
      targetSessionID: "root",
      targetName: "lead",
      content: "Done with the work",
      deliveredAt: 410,
    })
  })
})

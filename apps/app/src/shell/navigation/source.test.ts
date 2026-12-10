import { expect, test } from "bun:test"
import { ServerConnection } from "@/runtime/server/registry"
import { shownRoots } from "./source"

const LOCAL = ServerConnection.Key.make("local")

const REMOTE = ServerConnection.Key.make("https://remote.example")

const session = (id: string, projectID = "app") => ({ id, projectID })

const route = { type: "session" as const, server: LOCAL, sessionId: "on-screen" }

test("a closed project's sessions stay out of the list until it is used again", () => {
  const entries = [{ session: session("a") }, { session: session("b", "other") }]

  expect(shownRoots({ entries, closed: ["app"], route, server: LOCAL, root: (id) => id })).toEqual([
    { id: "b", projectID: "other" },
  ])
})

test("the family root of the session on screen is listed even though its project is closed, and the closed project's other sessions are not", () => {
  const entries = [{ session: session("root") }, { session: session("a") }]

  // The route shows a subagent of `root`, whose family root stays listed.
  expect(
    shownRoots({ entries, closed: ["app"], route, server: LOCAL, root: (id) => (id === "on-screen" ? "root" : id) }),
  ).toEqual([{ id: "root", projectID: "app" }])
})

test("only the listed server's route session is the exception", () => {
  const entries = [{ session: session("root") }]

  // The route shows a session of another server: its project stays closed here.
  expect(
    shownRoots({
      entries,
      closed: ["app"],
      route: { ...route, server: REMOTE },
      server: LOCAL,
      root: (id) => (id === "on-screen" ? "root" : id),
    }),
  ).toEqual([])
})

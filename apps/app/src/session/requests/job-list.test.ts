import { describe, expect, test } from "bun:test"
import { mergeJobList } from "./background"

const job = (id: string, status: string) => ({ id, status })

describe("mergeJobList", () => {
  test("drops a listed job that settled while the list loaded", () => {
    const jobs = mergeJobList([job("job_a", "running")], new Map([["job_a", job("job_a", "completed")]]))

    expect([...jobs.keys()]).toEqual([])
  })

  test("keeps a job that started while the list loaded", () => {
    const jobs = mergeJobList([job("job_a", "running")], new Map([["job_b", job("job_b", "running")]]))

    expect([...jobs.keys()]).toEqual(["job_a", "job_b"])
  })

  test("keeps the latest progress a job reported", () => {
    const running = (progress: number) => ({ id: "job_a", status: "running", progress: { progress, total: 4 } })
    const jobs = mergeJobList([running(1)], new Map([["job_a", running(2)]]))

    expect(jobs.get("job_a")?.progress).toEqual({ progress: 2, total: 4 })
  })
})

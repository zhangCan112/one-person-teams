import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { sanitizeMediaElement } from "./markdown-media"

beforeAll(() => GlobalRegistrator.register())

afterAll(() => GlobalRegistrator.unregister())

function element(html: string) {
  const template = document.createElement("template")
  template.innerHTML = html

  return template.content.firstElementChild!
}

test("strips remote media attributes while keeping inline media sources", () => {
  const remote = element('<img src="https://tracker.example/pixel.png" alt="tracker">')
  expect(sanitizeMediaElement(remote)).toBeUndefined()
  expect(remote.getAttribute("src")).toBeNull()
  expect(remote.getAttribute("alt")).toBe("tracker")

  const protocolRelative = element('<img src="//cdn.example/chart.png" alt="chart">')
  expect(sanitizeMediaElement(protocolRelative)).toBeUndefined()
  expect(protocolRelative.getAttribute("src")).toBeNull()

  const inline = element('<img src="data:image/png;base64,AA==" alt="inline">')
  expect(sanitizeMediaElement(inline)).toBeUndefined()
  expect(inline.getAttribute("src")).toBe("data:image/png;base64,AA==")

  const local = element('<img src="./local/chart.png" alt="local">')
  expect(sanitizeMediaElement(local)).toBe("./local/chart.png")
  expect(local.getAttribute("src")).toBeNull()

  const video = element(
    '<video src="http://media.example/video.mp4" poster="https://tracker.example/poster.png"><source src="https://media.example/video.webm" srcset="https://media.example/video.webm 1x"><track src="https://media.example/captions.vtt"></video>',
  )
  for (const media of [video, ...video.querySelectorAll("source, track")]) sanitizeMediaElement(media)
  expect(video.getAttribute("src")).toBeNull()
  expect(video.getAttribute("poster")).toBeNull()
  expect(video.querySelector("source")?.getAttribute("src")).toBeNull()
  expect(video.querySelector("source")?.getAttribute("srcset")).toBeNull()
  expect(video.querySelector("track")?.getAttribute("src")).toBeNull()

  const audio = element('<audio src="blob:http://localhost/audio"></audio>')
  sanitizeMediaElement(audio)
  expect(audio.getAttribute("src")).toBe("blob:http://localhost/audio")
})

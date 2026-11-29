import { describe, expect, test } from "bun:test"
import { OpenCode, type OpenCodeClient } from "@opencode/client"
import {
  FAKE_ENDPOINT,
  createFakeService,
  fakeChild,
  fakeEnd,
  fakeMove,
  fakeReply,
  fakeSession,
  fakeStep,
  type FakeService,
} from "./testing"

function clientOf(service: FakeService): OpenCodeClient {
  return OpenCode.make({ baseUrl: FAKE_ENDPOINT.url, headers: FAKE_ENDPOINT.headers, fetch: service.fetch })
}

function failure(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (error: unknown) => error,
  )
}

const FROM = "/work/from"
const TO = "/work/to"
const OTHER = "/work/other"
const MAIN = "/work/main"
const LINKED = "/work/linked"
const SUBPATH = ""
const UNKNOWN_ERROR = {
  _tag: "UnknownError",
  message: "Unexpected server error. Check server logs for details.",
  ref: "err_fake",
}

const projectOf = (directory: string) => `project:${directory}`

/** A directory and, when it is a linked worktree, the project of its main checkout. */
type Place = { directory: string; projectID?: string }

/** The location-switched message of a move from `from` to `to` made at `now`. */
function switched(id: string, now: number, from: Place, to: Place | string) {
  const target = typeof to === "string" ? { directory: to } : to
  return {
    id,
    time: { created: now },
    type: "location-switched" as const,
    projectID: target.projectID ?? projectOf(target.directory),
    subpath: SUBPATH,
    location: { directory: target.directory },
    previous: {
      location: { directory: from.directory },
      projectID: from.projectID ?? projectOf(from.directory),
      subpath: SUBPATH,
    },
  }
}

/** A session in `directory` that ran one turn and ended it as `outcome`. */
async function finished(
  client: OpenCodeClient,
  service: FakeService,
  directory = FROM,
  outcome: "succeeded" | "interrupted" = "succeeded",
) {
  const { id } = await client.session.create({ location: { directory } })
  await client.session.prompt({ sessionID: id, text: "go" })
  service.clock.now += 1
  fakeEnd(service, id, outcome)
  return id
}

/** A session in `directory` that is running its first turn. */
async function running(client: OpenCodeClient, directory = FROM) {
  const { id } = await client.session.create({ location: { directory } })
  await client.session.prompt({ sessionID: id, text: "go" })
  return id
}

const idlesOf = (service: FakeService, id: string) =>
  fakeSession(service, id).messages.filter((message) => message.type === "idle")

const moveRequests = (service: FakeService) => service.requests.filter((request) => request.path.endsWith("/move"))

describe("the fake service's move of a session that is not running", () => {
  test("switches its location and project, writes the two messages, ends as succeeded and answers 204", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    service.clock.now += 10
    const now = service.clock.now
    expect(await client.session.move({ sessionID: id, directory: TO })).toBeUndefined()
    expect(fakeSession(service, id).messages.slice(-2)).toEqual([
      switched(`${id}:message3`, now, { directory: FROM }, TO),
      { id: `${id}:message4`, time: { created: now }, type: "idle", outcome: "succeeded" },
    ])
    expect(await client.session.get({ sessionID: id })).toMatchObject({
      location: { directory: TO },
      projectID: projectOf(TO),
      outcome: "succeeded",
      time: { busy: now, idle: now, updated: now },
    })
    expect(await client.session.active()).toEqual({})
    expect(moveRequests(service).map(({ method, body }) => [method, body])).toEqual([["POST", { directory: TO }]])
  })

  test("sends the delivery the caller gave", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    await client.session.move({ sessionID: id, directory: TO, delivery: "queue" })
    expect(moveRequests(service).at(-1)?.body).toEqual({ directory: TO, delivery: "queue" })
    expect(fakeSession(service, id).location).toEqual({ directory: TO })
  })

  test("leaves an interrupted session succeeded while its earlier idle message keeps interrupted", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service, FROM, "interrupted")
    expect(fakeSession(service, id).outcome).toBe("interrupted")
    await client.session.move({ sessionID: id, directory: TO })
    expect(fakeSession(service, id).outcome).toBe("succeeded")
    expect(idlesOf(service, id).map((message) => message.type === "idle" && message.outcome)).toEqual([
      "interrupted",
      "succeeded",
    ])
  })

  test("is a 400 InvalidRequestError for a directory that does not exist, and changes nothing", async () => {
    const service = createFakeService({ missingDirectories: [TO] })
    const client = clientOf(service)
    const id = await finished(client, service)
    const before = structuredClone(fakeSession(service, id))
    expect(await failure(client.session.move({ sessionID: id, directory: TO }))).toMatchObject({
      _tag: "InvalidRequestError",
      message: `Directory does not exist: ${TO}`,
    })
    expect(fakeSession(service, id)).toEqual(before)
    expect(await client.session.active()).toEqual({})
  })

  test("is the router's SessionNotFoundError for a session that does not exist", async () => {
    const client = clientOf(createFakeService())
    expect(await failure(client.session.move({ sessionID: "ses_none", directory: TO }))).toHaveProperty(
      "name",
      "SessionNotFoundError",
    )
  })

  test("takes up what waits in the inbox, whatever its delivery, and starts a turn with no idle message", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    const queued = await client.session.prompt({ sessionID: id, text: "later", resume: false, delivery: "queue" })
    const steer = await client.session.prompt({ sessionID: id, text: "now", resume: false })
    service.clock.now += 10
    const now = service.clock.now
    await client.session.move({ sessionID: id, directory: TO })
    expect(fakeSession(service, id).messages.slice(-3)).toEqual([
      switched(`${id}:message3`, now, { directory: FROM }, TO),
      { id: queued.id, time: { created: now }, type: "user", text: "later" },
      { id: steer.id, time: { created: now }, type: "user", text: "now" },
    ])
    expect(idlesOf(service, id)).toHaveLength(1)
    expect(await client.session.inbox.list({ sessionID: id })).toEqual([])
    expect(Object.keys(await client.session.active())).toEqual([id])
    expect(fakeSession(service, id).time.busy).toBe(now)
    fakeEnd(service, id, "succeeded")
    expect(Object.keys(await client.session.active())).toEqual([])
  })

  test("leaves what waits in the inbox when the service does not run prompts, and ends at once", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    service.state.runsPrompts = false
    const waiting = await client.session.prompt({ sessionID: id, text: "later" })
    await client.session.move({ sessionID: id, directory: TO })
    expect(await client.session.inbox.list({ sessionID: id })).toEqual([waiting])
    expect(
      fakeSession(service, id)
        .messages.slice(-2)
        .map((message) => message.type),
    ).toEqual(["location-switched", "idle"])
    expect(await client.session.active()).toEqual({})
  })
})

describe("the fake service's move of a running session", () => {
  test("waits as a move item in the inbox, which lists it, and changes nothing yet", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await running(client)
    const now = service.clock.now
    await client.session.move({ sessionID: id, directory: TO })
    const [item, ...rest] = await client.session.inbox.list({ sessionID: id })
    expect(rest).toEqual([])
    expect(item).toEqual({
      id: item!.id,
      sessionID: id,
      time: { created: now },
      type: "move",
      delivery: "steer",
      payload: { location: { directory: TO }, projectID: projectOf(TO), subpath: SUBPATH },
    })
    expect(item!.id).toStartWith("msg_")
    expect(fakeSession(service, id).location).toEqual({ directory: FROM })
    expect(fakeSession(service, id).messages.map((message) => message.type)).toEqual(["user"])
    expect(Object.keys(await client.session.active())).toEqual([id])
  })

  test("is applied by the next step in the item's place, with no idle message of its own", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await running(client)
    const first = await client.session.prompt({ sessionID: id, text: "first" })
    await client.session.move({ sessionID: id, directory: TO })
    const last = await client.session.prompt({ sessionID: id, text: "last" })
    const [, move] = await client.session.inbox.list({ sessionID: id })
    service.clock.now += 5
    const now = service.clock.now
    expect(fakeStep(service, id)).toEqual([
      { id: first.id, time: { created: now }, type: "user", text: "first" },
      switched(move!.id, now, { directory: FROM }, TO),
      { id: last.id, time: { created: now }, type: "user", text: "last" },
    ])
    expect(await client.session.get({ sessionID: id })).toMatchObject({
      location: { directory: TO },
      projectID: projectOf(TO),
    })
    expect(idlesOf(service, id)).toEqual([])
    expect(await client.session.inbox.list({ sessionID: id })).toEqual([])
    expect(Object.keys(await client.session.active())).toEqual([id])
  })

  test("can be cancelled through the inbox like any item", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await running(client)
    await client.session.move({ sessionID: id, directory: TO })
    const [item] = await client.session.inbox.list({ sessionID: id })
    await client.session.inbox.cancel({ sessionID: id, inboxID: item!.id })
    expect(await client.session.inbox.list({ sessionID: id })).toEqual([])
    expect(fakeStep(service, id)).toEqual([])
    expect(fakeSession(service, id).location).toEqual({ directory: FROM })
  })

  test("with queue delivery stays in the inbox, and a step does not apply it", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await running(client)
    await client.session.move({ sessionID: id, directory: TO, delivery: "queue" })
    expect(await client.session.inbox.list({ sessionID: id })).toMatchObject([{ type: "move", delivery: "queue" }])
    expect(fakeStep(service, id)).toEqual([])
    expect(fakeSession(service, id).inbox).toHaveLength(1)
    expect(fakeSession(service, id).location).toEqual({ directory: FROM })
  })

  test("is copied by a fork like the other items", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await running(client)
    fakeReply(service, id, "done")
    await client.session.move({ sessionID: id, directory: TO })
    const fork = await client.session.fork({ sessionID: id })
    expect(await client.session.inbox.list({ sessionID: fork.id })).toMatchObject([
      { type: "move", sessionID: fork.id, payload: { location: { directory: TO } } },
    ])
  })
})

describe("the fake service's move of a session with children", () => {
  test("moves its direct children that are in the old directory, and theirs, and leaves one elsewhere", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const parent = await finished(client, service)
    const child = (await client.session.create({ parentID: parent, location: { directory: FROM } })).id
    const grandchild = (await client.session.create({ parentID: child, location: { directory: FROM } })).id
    const elsewhere = (await client.session.create({ parentID: parent, location: { directory: OTHER } })).id
    const below = (await client.session.create({ parentID: elsewhere, location: { directory: FROM } })).id
    await client.session.move({ sessionID: parent, directory: TO })
    for (const id of [parent, child, grandchild]) {
      expect(await client.session.get({ sessionID: id })).toMatchObject({
        location: { directory: TO },
        projectID: projectOf(TO),
        outcome: "succeeded",
      })
    }
    expect(fakeSession(service, child).messages.map((message) => message.type)).toEqual(["location-switched", "idle"])
    expect(await client.session.get({ sessionID: elsewhere })).toMatchObject({ location: { directory: OTHER } })
    expect(fakeSession(service, elsewhere).messages).toEqual([])
    expect(fakeSession(service, below).location).toEqual({ directory: FROM })
    expect(moveRequests(service)).toHaveLength(1)
  })

  test("applies the rule of a child's own state: a running child's move waits in its inbox", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const parent = await finished(client, service)
    const child = fakeChild(service, parent)
    await client.session.move({ sessionID: parent, directory: TO, delivery: "queue" })
    expect(child.location).toEqual({ directory: FROM })
    expect(child.inbox).toMatchObject([
      { type: "move", sessionID: child.id, delivery: "queue", payload: { location: { directory: TO } } },
    ])
    expect(Object.keys(await client.session.active())).toEqual([child.id])
  })
})

describe("the fake service's projects of linked worktrees", () => {
  test("gives a session created in a linked worktree the project of its main checkout", async () => {
    const service = createFakeService({ linkedWorktrees: { [LINKED]: MAIN } })
    const client = clientOf(service)
    const linked = await client.session.create({ location: { directory: LINKED } })
    const other = await client.session.create({ location: { directory: OTHER } })
    expect(linked.projectID).toBe(projectOf(MAIN))
    expect(other.projectID).toBe(projectOf(OTHER))
  })

  test("gives a session moved into a linked worktree the project of its main checkout, and moved out of it that of its new directory", async () => {
    const service = createFakeService({ linkedWorktrees: { [LINKED]: MAIN } })
    const client = clientOf(service)
    const id = await finished(client, service, OTHER)
    const now = service.clock.now
    await client.session.move({ sessionID: id, directory: LINKED })
    expect(fakeSession(service, id).projectID).toBe(projectOf(MAIN))
    expect(fakeSession(service, id).messages.at(-2)).toEqual(
      switched(`${id}:message3`, now, { directory: OTHER }, { directory: LINKED, projectID: projectOf(MAIN) }),
    )
    await client.session.move({ sessionID: id, directory: TO })
    expect(fakeSession(service, id).messages.at(-2)).toMatchObject({
      projectID: projectOf(TO),
      previous: { location: { directory: LINKED }, projectID: projectOf(MAIN) },
    })
  })

  test("reports the main checkout as the canonical directory of a linked one, and the directory asked for as its own", async () => {
    const client = clientOf(createFakeService({ linkedWorktrees: { [LINKED]: MAIN } }))
    expect(await client.location.get({ location: { directory: LINKED } })).toEqual({
      directory: LINKED,
      project: { id: projectOf(MAIN), directory: LINKED, canonical: MAIN },
    })
    expect(await client.location.get({ location: { directory: OTHER } })).toEqual({
      directory: OTHER,
      project: { id: projectOf(OTHER), directory: OTHER, canonical: OTHER },
    })
  })

  test("answers a refresh of the worktrees of a project with nothing, and records it", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    expect(await client.worktree.refresh({ projectID: projectOf(MAIN) })).toBeUndefined()
    expect(service.requests.at(-1)).toMatchObject({
      method: "POST",
      path: "/api/worktree/refresh",
      body: { projectID: projectOf(MAIN) },
    })
  })
})

describe("the fake service's diff of a turn whose directory is gone", () => {
  test("is the diff the session holds while the directory of its newest turn exists", async () => {
    const service = createFakeService({ missingDirectories: [OTHER] })
    const client = clientOf(service)
    const id = await finished(client, service)
    fakeSession(service, id).diff = [{ file: "a.txt", patch: "", additions: 1, deletions: 0, status: "added" }]
    expect(await client.session.diff({ sessionID: id })).toEqual(fakeSession(service, id).diff)
  })

  test("is a 500 UnknownError when the session has no user message and its current directory is missing", async () => {
    const service = createFakeService({ missingDirectories: [FROM] })
    const client = clientOf(service)
    const { id } = await client.session.create({ location: { directory: FROM } })
    expect(await failure(client.session.diff({ sessionID: id }))).toMatchObject(UNKNOWN_ERROR)
  })

  test("takes the current directory when no location was switched", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    service.state.missingDirectories = [FROM]
    expect(await failure(client.session.diff({ sessionID: id }))).toMatchObject(UNKNOWN_ERROR)
    service.state.missingDirectories = [TO]
    expect(await client.session.diff({ sessionID: id })).toEqual([])
  })

  test("takes the directory the first switch after the newest user message left", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    await client.session.move({ sessionID: id, directory: TO })
    service.state.missingDirectories = [TO]
    expect(await client.session.diff({ sessionID: id })).toEqual([])
    service.state.missingDirectories = [FROM]
    expect(await failure(client.session.diff({ sessionID: id }))).toMatchObject(UNKNOWN_ERROR)
  })

  test("takes the directory the newest switch before the newest user message names", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    await client.session.move({ sessionID: id, directory: TO })
    await client.session.prompt({ sessionID: id, text: "again" })
    service.state.missingDirectories = [FROM]
    expect(await client.session.diff({ sessionID: id })).toEqual([])
    service.state.missingDirectories = [TO]
    expect(await failure(client.session.diff({ sessionID: id }))).toMatchObject(UNKNOWN_ERROR)
  })

  test("follows the newest switch before the newest user message when the session moved several times", async () => {
    const service = createFakeService()
    const client = clientOf(service)
    const id = await finished(client, service)
    await client.session.move({ sessionID: id, directory: TO })
    await client.session.move({ sessionID: id, directory: OTHER })
    await client.session.prompt({ sessionID: id, text: "again" })
    service.state.missingDirectories = [FROM, TO]
    expect(await client.session.diff({ sessionID: id })).toEqual([])
    service.state.missingDirectories = [OTHER]
    expect(await failure(client.session.diff({ sessionID: id }))).toMatchObject(UNKNOWN_ERROR)
  })
})

describe("the fake service's fakeMove", () => {
  test("moves a session that is not running as the route does", async () => {
    const routed = createFakeService()
    const played = createFakeService()
    const id = await finished(clientOf(routed), routed)
    await finished(clientOf(played), played)
    routed.clock.now += 10
    played.clock.now += 10
    await clientOf(routed).session.move({ sessionID: id, directory: TO })
    expect(fakeMove(played, id, TO)).toBeUndefined()
    expect(fakeSession(played, id)).toEqual(fakeSession(routed, id))
    expect(played.state.active).toEqual([])
  })

  test("leaves a move item in the inbox of a session that is running, which a step applies", async () => {
    const service = createFakeService()
    const id = await running(clientOf(service))
    fakeMove(service, id, TO)
    expect(fakeSession(service, id).inbox).toMatchObject([
      { type: "move", delivery: "steer", payload: { location: { directory: TO } } },
    ])
    expect(fakeSession(service, id).location).toEqual({ directory: FROM })
    expect(fakeStep(service, id)).toMatchObject([{ type: "location-switched", location: { directory: TO } }])
    expect(fakeSession(service, id).location).toEqual({ directory: TO })
  })

  test("throws for a session the fake service does not hold", () => {
    const service = createFakeService()
    expect(() => fakeMove(service, "ses_none", TO)).toThrow("The fake service holds no session ses_none")
  })
})

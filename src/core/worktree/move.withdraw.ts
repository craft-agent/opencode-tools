import { z } from "zod"
import type { ServiceConnection } from "../service/connect"
import { inboxOf } from "../service/reply.control"

/** The type of the inbox item a move waits as. */
const MOVE_ITEM = "move"

const movePayload = z.looseObject({ payload: z.looseObject({ location: z.looseObject({ directory: z.string() }) }) })

/** Whether `item` is a move to `directory`. */
function movesTo(item: unknown, directory: string): boolean {
  const parsed = movePayload.safeParse(item)
  return parsed.success && parsed.data.payload.location.directory === directory
}

/** Cancels the moves to `destination` that wait in the session's inbox, which would land later where the session is not to be. */
export async function withdrawMoves(service: ServiceConnection, sessionID: string, destination: string): Promise<void> {
  const { client } = service
  const waiting = inboxOf(await client.session.inbox.list({ sessionID })).filter(
    (item) => item.type === MOVE_ITEM && movesTo(item, destination),
  )
  for (const item of waiting) await client.session.inbox.cancel({ sessionID, inboxID: item.id })
}

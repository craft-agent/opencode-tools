import type { ServiceConnection } from "../service/connect"
import { messagesOf, type MessageEntry } from "../service/reply.run"
import { RESULT_PAGE } from "./read.schemas"

/** The newest `RESULT_PAGE` messages of a session, newest first: where a run's newest turn is read from. */
export async function newestMessages(service: ServiceConnection, sessionID: string): Promise<MessageEntry[]> {
  return messagesOf(await service.client.message.list({ sessionID, limit: RESULT_PAGE, order: "desc" }))
}

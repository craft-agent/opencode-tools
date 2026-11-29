import { isToolError } from "../errors"
import type { ServiceConnection } from "../service/connect"
import { messagesOf, type RetryEntry } from "../service/reply.run"

/** The attempt at which a wait gives up on a run that keeps retrying its provider. */
export const RETRY_HANDBACK_ATTEMPT = 3

/** What an error of the provider names when more attempts will not cure it: a limit, as a word that starts the type or follows a separator, so that `moderated` is no rate. */
const LIMIT = /(?:^|[._-])(?:quota|limit|rate[._-]?limit)/
/** What an error of the provider names when more attempts will not cure it: a login the provider refused. */
const REFUSED_LOGIN = /auth/
const PROVIDER_ERROR_PREFIX = "provider."

/** A retry, and whether it is the run's own session's: a subagent's is not. */
export type RunRetry = RetryEntry & { own: boolean }

/** Whether an error is the provider's, by its type, lowered. */
function providerType(error: { type: string }): string | undefined {
  const type = error.type.toLowerCase()
  return type.startsWith(PROVIDER_ERROR_PREFIX) ? type : undefined
}

/** Whether the service wrote the error for a limit of the provider: a type of the provider's that names a rate, a limit or a quota. Its words are never read. */
export function isLimit(error: { type: string }): boolean {
  const type = providerType(error)
  return type !== undefined && LIMIT.test(type)
}

/** Whether a wait hands back a run that is retrying like this: from the third attempt on, and at once for a limit or a refused login. */
export function handsBack(retry: RetryEntry): boolean {
  if (retry.attempt >= RETRY_HANDBACK_ATTEMPT) return true
  const type = providerType(retry.error)
  return isLimit(retry.error) || (type !== undefined && REFUSED_LOGIN.test(type))
}

/** The retry a result shows of those found: one a wait hands back, else the one the service will try again last. */
export function pickRetry<Retry extends RetryEntry>(retries: readonly Retry[]): Retry | undefined {
  return retries.find(handsBack) ?? [...retries].sort((a, b) => b.at - a.at)[0]
}

/**
 * The retry the newest assistant message of each session carries, if any: one
 * read of one message per session, marked as the run's own session's or not.
 * A subagent's session that has vanished has none; the run's own, `rootID`, is
 * `not_found`.
 */
export async function readRetries(
  service: ServiceConnection,
  rootID: string,
  sessionIDs: readonly string[],
): Promise<RunRetry[]> {
  const found = await Promise.all(
    [...new Set([rootID, ...sessionIDs])].map(async (sessionID): Promise<RunRetry | undefined> => {
      try {
        const page = await service.client.message.list({ sessionID, limit: 1, order: "desc", type: "assistant" })
        const retry = messagesOf(page)[0]?.retry
        return retry === undefined ? undefined : { ...retry, own: sessionID === rootID }
      } catch (error) {
        if (sessionID !== rootID && isToolError(error) && error.code === "not_found") return undefined
        throw error
      }
    }),
  )
  return found.filter((retry): retry is RunRetry => retry !== undefined)
}

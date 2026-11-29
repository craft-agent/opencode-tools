import { cleaned } from "../service/errors"

/** What a failure says of itself in a warning. */
export function reasonOf(error: unknown): string {
  return error instanceof Error ? cleaned(error.message) : "an unexpected error"
}

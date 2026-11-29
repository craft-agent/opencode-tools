import { ToolError } from "../errors"

/** The error of a call refused for `reason`: `invalid_argument` with the reason in `details`. */
export function refused(reason: string, message: string): ToolError {
  return new ToolError("invalid_argument", message, { details: { reason } })
}

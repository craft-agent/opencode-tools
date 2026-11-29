import { ToolError, type ErrorDetails } from "../errors"

/** The error of a call refused for `reason`: `invalid_argument` with the reason in `details`, after any other `details` the refusal has. */
export function refused(reason: string, message: string, details: ErrorDetails = {}): ToolError {
  return new ToolError("invalid_argument", message, { details: { ...details, reason } })
}

/**
 * Test support for the tests of a session the tools moved: the move as the
 * service makes it, and the binding as the tools leave it. Imported by tests
 * only; it uses no test runner's API.
 */
import { fakeMove, fakeSession, type FakeService, type FakeSession } from "../service/testing"
import { bindingOf, withBinding, withMoved } from "./binding"

/**
 * Moves the run's session to `directory` as the service does, then sets its
 * binding's `moved` to the idle time the move left, as the tools do. Returns
 * the session.
 */
export function movedRun(service: FakeService, sessionID: string, directory: string): FakeSession {
  fakeMove(service, sessionID, directory)
  const session = fakeSession(service, sessionID)
  const binding = bindingOf(session.metadata)
  if (binding === undefined) throw new Error(`The fake session ${sessionID} holds no binding`)
  session.metadata = withBinding(session.metadata, withMoved(binding, session.time.idle))
  return session
}

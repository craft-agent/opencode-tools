/**
 * Test support for the tests of the model of a start: a fake service that
 * lists models of two providers, one of which cannot call tools, and a setup
 * that allows the provider `acme`. Imported by tests only; it uses no test
 * runner's API.
 */
import { fakeModel, fakeSession } from "../service/testing"
import { bindingOf, type Binding } from "./binding"
import { requestsTo, startSetup, type StartSetup } from "./start.testing"

/** The models the service lists: `acme/model-1` (the service's default), `acme/model-2` with the variants `low` and `high`, `acme/tiny` that cannot call tools, and `globex/model-1`, `globex/model-2` (with the variants `low` and `high`) and `globex/model-3`. */
export function listedModels() {
  return [
    fakeModel("model-1"),
    fakeModel("model-2", { variants: ["low", "high"] }),
    fakeModel("tiny", { tools: false }),
    fakeModel("model-1", { providerID: "globex" }),
    fakeModel("model-2", { providerID: "globex", variants: ["low", "high"] }),
    fakeModel("model-3", { providerID: "globex" }),
  ]
}

/** The setup of a start under the models of `listedModels`, with the provider `acme` allowed unless `options` say otherwise. */
export function modelSetup(options: Record<string, unknown> = {}): Promise<StartSetup> {
  return startSetup({ state: { models: listedModels() }, options: { allowed_providers: ["acme"], ...options } })
}

/** The binding the fake holds for the session. */
export function bindingHeld(setup: StartSetup, sessionID: string): Binding | undefined {
  return bindingOf(fakeSession(setup.service, sessionID).metadata)
}

/** The models the service was asked to switch sessions to, in order. */
export function switchesOf(setup: StartSetup): unknown[] {
  return requestsTo(setup.service, "/model")
    .filter((request) => request.method === "POST")
    .map((request) => (request.body as { model: unknown }).model)
}

/** Lets the session be started again: nothing runs. */
export function settle(setup: StartSetup): void {
  setup.service.state.active = []
}

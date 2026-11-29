import { methodArguments } from "../methods"
import { historyReadInput, type HistoryReadInput, type HistoryReadMethod } from "./read.schemas"

type ArgumentName = keyof HistoryReadInput & string

/** The arguments each method takes besides the shared ones. */
const METHOD_ARGUMENTS: Readonly<Record<HistoryReadMethod, readonly ArgumentName[]>> = {
  list: ["from", "to", "days", "timezone", "directory", "agent", "model", "kind", "own", "archived", "offset"],
  get: ["session"],
}

/** The argument rules of `opencode_history_read`'s methods: what a method refuses, and what it requires. */
export const { refuseForeignArguments, requireArgument } = methodArguments<HistoryReadInput>({
  names: Object.keys(historyReadInput.shape) as ArgumentName[],
  shared: ["method", "titles", "costs"],
  methods: METHOD_ARGUMENTS,
})

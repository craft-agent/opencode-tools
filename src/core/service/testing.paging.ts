/**
 * How the fake service (see `testing.ts`) pages a list: every page that holds
 * anything comes with the cursor of the next, the last page too, and an empty
 * page with none. A cursor is text only the fake understands: the offset of
 * the next page and the filters of the request that made it. It uses no test
 * runner's API.
 */

/** What the fake's cursor starts with: the rest is the offset of the next page and its filters, which only the fake understands. */
const CURSOR_PREFIX = "offset:"
/** The `order` that lists the oldest first. */
export const ORDER_ASC = "asc"
/** The `order` that lists the newest first, which is the default. */
export const ORDER_DESC = "desc"
/** What ends the offset of a cursor and starts its filters. */
const FILTERS_SEPARATOR = "?"

/** The query parameters a cursor carries, by name, as the request wrote them. */
type PageFilters = Record<string, string>

/** The cursors of a page: both null on an empty page, only `next` otherwise. `previous` on a non-empty page is not modelled. */
type PageCursor = { previous: null; next: null } | { next: string }

/** What a cursor says: where the next page starts, and the filters it was made with. */
type ReadCursor = { offset: number; filters: PageFilters }

/** The parameters of `query` named in `names`, those it has. */
export function filtersOf(query: Record<string, string>, names: readonly string[]): PageFilters {
  return Object.fromEntries(
    names.flatMap((name): [string, string][] => (query[name] === undefined ? [] : [[name, query[name]]])),
  )
}

/** What a cursor says, or `undefined` when `cursor` is absent or not one the fake made. */
export function readCursor(cursor: string | undefined): ReadCursor | undefined {
  if (cursor === undefined || !cursor.startsWith(CURSOR_PREFIX)) return undefined
  const [offset, filters = ""] = cursor.slice(CURSOR_PREFIX.length).split(FILTERS_SEPARATOR)
  if (offset === undefined || !/^\d+$/.test(offset)) return undefined
  return { offset: Number(offset), filters: Object.fromEntries(new URLSearchParams(filters)) }
}

/** The page of `rows` from `start`, at most `limit` rows, with the cursor of the page after it, which carries `filters`. */
export function pageOf<T>(
  rows: readonly T[],
  start: number,
  limit: number,
  filters: PageFilters,
): { data: T[]; cursor: PageCursor } {
  const data = rows.slice(start, start + limit)
  if (data.length === 0) return { data, cursor: { previous: null, next: null } }
  return {
    data,
    cursor: { next: `${CURSOR_PREFIX}${start + data.length}${FILTERS_SEPARATOR}${new URLSearchParams(filters)}` },
  }
}

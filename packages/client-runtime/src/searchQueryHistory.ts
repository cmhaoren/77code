export const SEARCH_QUERY_HISTORY_LIMIT = 10;

export function rememberSearchQuery(history: ReadonlyArray<string>, value: string) {
  const query = value.trim();
  return query.length === 0
    ? history
    : [query, ...history.filter((previous) => previous !== query)].slice(
        0,
        SEARCH_QUERY_HISTORY_LIMIT,
      );
}

export function forgetSearchQuery(history: ReadonlyArray<string>, value: string) {
  const query = value.trim();
  return history.filter((previous) => previous !== query);
}

export function clearSearchQueryHistory(): ReadonlyArray<string> {
  return [];
}

export function readSearchQueryHistory(value: unknown): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((query): query is string => typeof query === "string")
        .map((query) => query.trim())
        .filter(Boolean),
    ),
  ].slice(0, SEARCH_QUERY_HISTORY_LIMIT);
}

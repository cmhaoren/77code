import { describe, expect, it } from "vite-plus/test";

import {
  clearSearchQueryHistory,
  forgetSearchQuery,
  readSearchQueryHistory,
  rememberSearchQuery,
  SEARCH_QUERY_HISTORY_LIMIT,
} from "./searchQueryHistory.ts";

describe("rememberSearchQuery", () => {
  it("stores the query trimmed of surrounding whitespace", () => {
    expect(rememberSearchQuery([], "  react hooks \n")).toEqual(["react hooks"]);
  });

  it("ignores empty and whitespace-only queries", () => {
    expect(rememberSearchQuery(["react"], "")).toEqual(["react"]);
    expect(rememberSearchQuery(["react"], "  \t ")).toEqual(["react"]);
  });

  it("keeps a single entry per query and moves a repeat search to the front", () => {
    const history = rememberSearchQuery(rememberSearchQuery([], "react"), "vue");

    expect(rememberSearchQuery(history, "react")).toEqual(["react", "vue"]);
  });

  it("drops the oldest entries beyond the history limit", () => {
    let history: ReadonlyArray<string> = [];
    for (let index = 0; index <= SEARCH_QUERY_HISTORY_LIMIT; index += 1) {
      history = rememberSearchQuery(history, `query ${index}`);
    }

    expect(history).toHaveLength(SEARCH_QUERY_HISTORY_LIMIT);
    expect(history[0]).toBe(`query ${SEARCH_QUERY_HISTORY_LIMIT}`);
    expect(history.at(-1)).toBe("query 1");
  });
});

describe("readSearchQueryHistory", () => {
  it("keeps string entries, trims them, and drops blanks and duplicates", () => {
    expect(readSearchQueryHistory([" react ", 42, "", "   ", "react", null])).toEqual(["react"]);
  });

  it("returns an empty history for values that are not an array", () => {
    expect(readSearchQueryHistory(undefined)).toEqual([]);
    expect(readSearchQueryHistory({ queries: ["react"] })).toEqual([]);
    expect(readSearchQueryHistory("react")).toEqual([]);
  });

  it("caps a restored history at the history limit", () => {
    const saved = Array.from(
      { length: SEARCH_QUERY_HISTORY_LIMIT + 2 },
      (_, index) => `query ${index}`,
    );
    const restored = readSearchQueryHistory(saved);

    expect(restored).toHaveLength(SEARCH_QUERY_HISTORY_LIMIT);
    expect(restored[0]).toBe("query 0");
    expect(restored.at(-1)).toBe(`query ${SEARCH_QUERY_HISTORY_LIMIT - 1}`);
  });
});

describe("forgetSearchQuery", () => {
  it("removes a single query matched after trimming", () => {
    expect(forgetSearchQuery(["react hooks", "vue"], "  react hooks ")).toEqual(["vue"]);
  });

  it("leaves the history unchanged when the query is not remembered", () => {
    expect(forgetSearchQuery(["react", "vue"], "svelte")).toEqual(["react", "vue"]);
  });
});

describe("clearSearchQueryHistory", () => {
  it("returns an empty history", () => {
    expect(clearSearchQueryHistory()).toEqual([]);
  });
});

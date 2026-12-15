export const SEARCH_HISTORY_KEY = "recentSearches";
const HISTORY_LIMIT = 20;
const QUERY_LIMIT = 200;
const PROVIDERS = {
  google: { url: "https://www.google.com/complete/search?client=firefox", parameter: "q" },
  duckduckgo: { url: "https://duckduckgo.com/ac/?type=list", parameter: "q" },
  bing: { url: "https://api.bing.com/qsonhs.aspx?type=cb", parameter: "q" },
  yandex: { url: "https://suggest.yandex.ru/suggest-ff.cgi?uil=ru", parameter: "part" },
};

export function suggestionPermissions(provider) {
  if (!Object.hasOwn(PROVIDERS, provider)) return null;
  return {
    origins: [`${new URL(PROVIDERS[provider].url).origin}/*`],
    data_collection: ["searchTerms"],
  };
}

export function queryKey(text) {
  return text.normalize("NFKC").toLowerCase();
}

function queryList(value) {
  return Array.isArray(value) ? value.filter(text => typeof text === "string" &&
    text.length <= QUERY_LIMIT && text.trim()).slice(0, HISTORY_LIMIT) : [];
}

export async function recentQueries() {
  const result = await browser.storage.local.get(SEARCH_HISTORY_KEY);
  return queryList(result[SEARCH_HISTORY_KEY]);
}

export function rememberQuery(text) {
  if (text.length > QUERY_LIMIT) return;
  const key = queryKey(text);
  return navigator.locks.request(SEARCH_HISTORY_KEY, async () => {
    const history = await recentQueries();
    const next = [text, ...history.filter(item => queryKey(item) !== key)].slice(0, HISTORY_LIMIT);
    await browser.storage.local.set({ [SEARCH_HISTORY_KEY]: next });
  });
}

export function clearSearchHistory() {
  return navigator.locks.request(SEARCH_HISTORY_KEY, () => browser.storage.local.remove(SEARCH_HISTORY_KEY));
}

export async function fetchSuggestions(provider, text, signal) {
  if (text.length < 2 || text.length > QUERY_LIMIT || /^\S+:\/\/|^\S+@\S+\.\S+$/.test(text)) return [];
  const permissions = suggestionPermissions(provider);
  if (!permissions || !await browser.permissions.contains(permissions) || signal.aborted) return [];
  const { url, parameter } = PROVIDERS[provider];
  const endpoint = new URL(url);
  endpoint.searchParams.set(parameter, text);
  const response = await fetch(endpoint, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) return [];
  const data = await response.json();
  const suggestions = provider === "bing" ?
    data?.AS?.Results?.find(result => result.Type === "AS")?.Suggests?.map(result => result.Txt) : data?.[1];
  return queryList(suggestions);
}

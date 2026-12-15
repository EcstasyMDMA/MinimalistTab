import { SEARCH_HISTORY_KEY, fetchSuggestions, queryKey, recentQueries, rememberQuery } from "./search-sources.js";

const SUGGESTION_DELAY = 240;

export function createSearchMenu(form) {
  const input = form.elements.query;
  const list = form.querySelector("#search-suggestions");
  const privateTab = browser.extension.inIncognitoContext;
  let enabled = false;
  let historyEnabled = false;
  let provider = "off";
  let open = false;
  let history = [];
  let online = [];
  let items = [];
  let selected = -1;
  let historyRequest = 0;
  let timer;
  let request;

  function select(index, scroll = false) {
    selected = index;
    for (const [row, option] of Array.from(list.children).entries()) {
      option.setAttribute("aria-selected", String(index === row));
    }
    const option = list.children[index];
    if (option) {
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function render() {
    const current = items[selected]?.text;
    const query = queryKey(input.value.trim());
    const recent = historyEnabled ? history.filter(text => queryKey(text).includes(query)).slice(0, 5) : [];
    const seen = new Set();
    items = [];
    if (open) {
      for (const [texts, local] of [[recent, true], [online, false]]) {
        for (const text of texts) {
          const key = queryKey(text);
          if (seen.has(key) || items.length >= 10) continue;
          seen.add(key);
          items.push({ text, local });
        }
      }
    }
    const options = items.map(({ text, local }, index) => {
      const option = document.createElement("li");
      option.id = `search-suggestion-${index}`;
      option.dataset.index = index;
      option.setAttribute("role", "option");
      const description = local ? "Недавний запрос: {query}" : "Подсказка: {query}";
      option.setAttribute("aria-label", I18n.text(description, { query: text }));
      const icon = document.createElement("span");
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = local ? "◷" : "⌕";
      const label = document.createElement("span");
      label.textContent = text;
      option.append(icon, label);
      return option;
    });
    list.replaceChildren(...options);
    list.hidden = !options.length;
    input.setAttribute("aria-expanded", String(!list.hidden));
    select(items.findIndex(item => item.text === current));
  }

  function loadHistory() {
    const id = ++historyRequest;
    recentQueries().then(result => {
      if (id !== historyRequest) return;
      history = result;
      if (open) render();
    }).catch(error => console.error("Не удалось прочитать недавние запросы:", error));
  }

  function cancelSuggestions() {
    clearTimeout(timer);
    request?.abort();
    online = [];
  }

  function close() {
    cancelSuggestions();
    open = false;
    if (!list.hidden) render();
  }

  function openList() {
    if (!enabled || document.hidden || document.activeElement !== input || open) return;
    open = true;
    if (historyEnabled) loadHistory();
    render();
  }

  function onInput(composing) {
    cancelSuggestions();
    selected = -1;
    openList();
    if (!open) return;
    render();
    if (provider === "off" || composing) return;
    const text = input.value.trim();
    request = new AbortController();
    const { signal } = request;
    timer = setTimeout(async () => {
      try {
        const suggestions = await fetchSuggestions(provider, text, signal);
        if (signal.aborted) return;
        online = suggestions;
        render();
      } catch {
        // Leave local results available when the provider is unreachable.
      }
    }, SUGGESTION_DELAY);
  }

  function submitItem(index) {
    if (!items[index]) return;
    input.value = items[index].text;
    close();
    form.requestSubmit();
  }

  input.addEventListener("focus", openList);
  input.addEventListener("click", openList);
  input.addEventListener("blur", close);
  input.addEventListener("input", event => onInput(event.isComposing));
  input.addEventListener("compositionend", () => onInput(false));
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close();
    } else if (event.key === "Enter" && selected >= 0) {
      event.preventDefault();
      submitItem(selected);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      openList();
      if (!items.length) return;
      const down = event.key === "ArrowDown";
      const next = selected < 0 ? (down ? 0 : items.length - 1) :
        (selected + (down ? 1 : items.length - 1)) % items.length;
      event.preventDefault();
      select(next, true);
    }
  });
  list.addEventListener("mousedown", event => event.preventDefault());
  list.addEventListener("click", event => {
    const option = event.target.closest("[data-index]");
    if (option) submitItem(Number(option.dataset.index));
  });
  document.addEventListener("pointerdown", event => {
    if (open && !form.contains(event.target)) close();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) close();
  });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && historyEnabled && Object.hasOwn(changes, SEARCH_HISTORY_KEY)) loadHistory();
  });
  browser.permissions.onRemoved.addListener(({ data_collection, origins }) => {
    if (provider !== "off" && (data_collection?.includes("searchTerms") || origins?.length)) {
      cancelSuggestions();
      if (open) render();
    }
  });

  return {
    configure(preferences) {
      const useHistory = preferences.showSearch && preferences.searchHistory && !privateTab;
      const service = preferences.showSearch && !privateTab ? preferences.searchSuggestions : "off";
      if (enabled === preferences.showSearch && historyEnabled === useHistory && provider === service) return;
      close();
      enabled = preferences.showSearch;
      historyEnabled = useHistory;
      provider = service;
      if (!useHistory) {
        historyRequest += 1;
        history = [];
      }
      if (input === document.activeElement) openList();
    },
    close,
    async remember(text) {
      if (!historyEnabled) return;
      try {
        await rememberQuery(text);
      } catch (error) {
        console.error("Не удалось сохранить недавний запрос:", error);
      }
    },
  };
}

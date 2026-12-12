"use strict";

// Build once per text key and language. Only the visible excerpts need a character offset map.
function searchFold(value) {
  return value.normalize("NFKC").toLowerCase().replace(/§[\w!]/g, "")
    .replace(/\[[^\]]*]/g, "").replace(/[\s\p{P}\p{Z}\p{Cf}]+/gu, "");
}

function searchTerms(key) {
  if (normalizedKeys.has(key)) return normalizedKeys.get(key);
  const value = word(key);
  const alternatives = dynamicParts(value).flatMap(name =>
    (Object.hasOwn(pack.scriptedText, name) ? pack.scriptedText[name] : []).map(item => word(item.key)));
  const forms = [...new Set([value, ...alternatives])].map(raw => ({
    raw, folded: searchFold(raw),
    parts: raw.includes("[") ? raw.split(/\[[^[\]]+]/).map(searchFold) : null
  }));
  normalizedKeys.set(key, forms);
  return forms;
}

function searchQuery(value) {
  const id = normalized(value);
  const terms = [...new Set(value.trim().split(/\s+/).map(searchFold).filter(Boolean))];
  return {id, folded: searchFold(value), terms: terms.length > 1 && terms.length <= 10 ? terms : []};
}

// Names in a save can replace script placeholders. Require literal text on both sides,
// or a longer literal fragment adjoining an initial/final placeholder. Never compile user input.
function matchesDynamic(parts, query) {
  if (!parts || query.length < 5 || query.length > 4096) return false;
  for (let i = 0; i + 1 < parts.length; i++) {
    const left = parts[i], right = parts[i + 1];
    const limit = Math.min(left.length, query.length - 1, 80);
    for (let length = limit; length >= (i === 0 && !left ? 0 : 1); length--) {
      if (length && !left.endsWith(query.slice(0, length))) continue;
      let offset = length, count = length;
      for (let j = i + 1; j < parts.length; j++) {
        const fragment = parts[j];
        if (!fragment) {
          if (j === parts.length - 1 && count >= 6 && query.length - offset <= 48) return true;
          continue;
        }
        const rest = query.slice(offset);
        const at = rest.indexOf(fragment);
        if (at >= 0 && at <= 48) {
          count += fragment.length;
          offset += at + fragment.length;
          if (offset === query.length && count >= (length && right ? 4 : 6)) return true;
          continue;
        }
        const min = Math.max(1, (length ? 4 : 6) - count);
        for (let n = Math.min(rest.length, fragment.length); n >= Math.max(min, rest.length - 48); n--)
          if (fragment.startsWith(rest.slice(-n))) return true;
        break;
      }
    }
  }
  return false;
}

function eventMatch(row, index, query) {
  const id = manifest.ids[index].toLowerCase();
  if (id === query.id) return {index, rank: 0};
  if (!visible(row) || !query.folded) return null;
  const needle = query.folded;
  let best = id.includes(query.id) && query.id ? {index, rank: 4} : null;
  const unmatched = new Set(query.terms);
  let partial;
  for (const key of [...row.titles, ...row.fields]) {
    const heading = row.titles.includes(key);
    const option = row.names.findIndex(slot => slot.includes(key));
    const reply = option < 0 ? row.replies.findIndex(slot => slot.includes(key)) : -1;
    const isReply = reply >= 0;
    if (!spoilers && isReply && !heading && !row.descriptions.includes(key)) continue;
    for (const form of searchTerms(key)) {
      const {folded, raw, parts} = form;
      if (!folded) continue;
      const direct = folded.includes(needle);
      const rank = direct ? (heading ? folded === needle ? 1 : folded.startsWith(needle) ? 2 : 3 : 5) :
        (!best && matchesDynamic(parts, needle) ? 6 : 9);
      if (rank === 1) return {index, rank, heading: raw};
      const hit = () => ({
        index, rank, heading: heading ? raw : null, snippet: heading ? null : raw,
        choice: (isReply ? reply : option) + 1,
        field: isReply ? "reply" : option >= 0 ? "choice" : row.descriptions.includes(key) ? "description" : "kind.source"
      });
      if (rank < (best?.rank ?? 9)) best = hit();
      if (best && !heading && rank <= 5) return best;
      if (!best) for (const term of unmatched) {
        if (folded.includes(term)) {
          unmatched.delete(term);
          if (!partial || option >= 0 || isReply) partial = hit();
        }
      }
    }
  }
  return best || (partial && !unmatched.size ? {...partial, rank: 7} : null);
}

function automaticHit(hits) {
  if (hits.length === 1) return hits[0];
  const top = hits[0];
  if (top && !top.goal && top.rank <= 1 && hits[1]?.rank !== top.rank) return top;
  return null;
}

function resultContext(row, id) {
  const origin = row.sources.map(key => named(key, "", id)).find(value => value && value !== gameTitle(id));
  const category = row.categories.map(key => ui("kind." + key))[0] ||
    (row.replies.some(keys => keys.length) ? ui("dialogue") : "");
  return [category, origin].filter(Boolean).join(" · ");
}

function excerpt(raw, id, query) {
  const value = prose(raw, id).replace(/\s+/g, " ").trim();
  const folded = searchFold(value);
  const match = [query.folded, ...query.terms].find(term => term && folded.includes(term));
  const pos = match ? folded.indexOf(match) : -1;
  let start = 0, end = 0, length = 0;
  if (pos >= 0) {
    for (const char of value) {
      length += searchFold(char).length;
      if (length <= pos) start += char.length;
      end += char.length;
      if (length >= pos + match.length) break;
    }
  }
  const line = el("span", undefined, "result-snippet");
  const left = Math.max(0, start - 30), right = left + 126;
  if (left) line.append("…");
  line.append(value.slice(left, start));
  if (end > start) line.append(el("mark", value.slice(start, Math.min(end, right))));
  line.append(value.slice(end, right));
  if (value.length > right) line.append("…");
  return line;
}

function drawResults(route) {
  const query = searchQuery(route.q);
  const headings = new Map(), counts = new Map();
  for (const [position, hit] of matches.entries()) {
    const id = hit.goal?.id || manifest.ids[hit.index];
    const label = hit.goal?.label || (hit.heading ? prose(hit.heading, id) : gameTitle(id));
    counts.set(label, (counts.get(label) || 0) + 1);
    if (position >= renderCount) continue;
    if (!headings.has(label)) headings.set(label, []);
    headings.get(label).push({id, hit});
  }
  resultList.replaceChildren();
  for (const [label, group] of headings) {
    const item = el("li", undefined, "result-group");
    if (group.length > 1) {
      item.append(el("h3", label + " · " + formatNumber(counts.get(label))));
    }
    for (const {id, hit} of group) {
      const row = rows[indices.get(id)], anchor = link("", resultUrl(hit, route));
      anchor.dataset.eventResult = id;
      const head = el("span", undefined, "hit-heading");
      if (group.length === 1) head.append(el("strong", label));
      const context = hit.goal ? [gameTitle(id), hit.goal.choice && buttonTitle(id, hit.goal.choice)].filter(Boolean).join(" · ")
        : resultContext(row, id);
      if (context && context !== label) head.append(el("span", context, "hit-context"));
      head.append(el("span", id, "result-id"));
      anchor.append(head);
      const body = hit.snippet || row.descriptions.map(key => named(key, "", id)).find(Boolean);
      if (body) {
        const line = excerpt(body, id, query);
        if (hit.snippet) line.prepend(el("b", ui(hit.field) + " · "));
        anchor.append(line);
      }
      if (!hit.goal && !hit.choice && row.names.length)
        anchor.append(el("span", row.names.slice(0, 2).map((_, i) => buttonTitle(id, i + 1)).join("  /  "), "hit-options"));
      if (group.length > 1) anchor.setAttribute("aria-label", label + " · " + anchor.textContent);
      item.append(anchor);
    }
    resultList.append(item);
  }
  byId("more-results").hidden = renderCount >= matches.length;
}

let recentViews = [];
const collectionFeatures = ["shelf.horizon", "shelf.precursors", "shelf.cluster", "shelf.crisis"];

function historyKey() {
  return "stellaris-events-recent:" + manifest.gameVersion + ":" + (manifest.gameChecksum || "");
}

function restoreRecent() {
  try {
    const stored = JSON.parse(localStorage.getItem(historyKey()));
    if (Array.isArray(stored)) recentViews = stored.filter(hash =>
      typeof hash === "string" && hash.startsWith("#") && indices.has(readRoute(hash).id)).slice(0, 16);
  } catch { /* Recent entries also work in memory in offline viewers. */ }
}

function updateRecent(hash) {
  if (hash) {
    const route = readRoute(hash);
    if (!indices.has(route.id)) return;
    recentViews = [hash, ...recentViews.filter(other => {
      const item = readRoute(other);
      return item.id !== route.id || item.mode !== route.mode;
    })].slice(0, 16);
  } else recentViews = [];
  try { localStorage.setItem(historyKey(), JSON.stringify(recentViews)); } catch { /* Optional. */ }
}

function recentSection(parent, route) {
  const recent = recentViews.map(hash => ({hash, item: readRoute(hash)})).filter(({item}) =>
    (route.mode === "home" || item.mode === route.mode) && (spoilers || item.mode !== "reverse") &&
    visible(rows[indices.get(item.id)])).slice(0, 4);
  if (!recent.length) return;
  const band = el("section", undefined, "recent");
  const heading = el("div", undefined, "lookup-actions");
  heading.append(el("h3", ui("shelf.recent")), clickButton(ui("shelf.clear"), () => {
    updateRecent(null);
    band.remove();
  }, "clear-recent"));
  const list = el("ul", undefined, "shelf-list recent-list");
  for (const {hash, item} of recent) {
    const li = el("li"), anchor = link(gameTitle(item.id), hash);
    anchor.append(el("span", ui(item.mode) + " · " + item.id, "term"));
    li.append(anchor);
    list.append(li);
  }
  band.append(heading, list);
  parent.append(band);
}

function collectionName(key, ids) {
  if (!key.startsWith("chain:")) return ui(key);
  const chain = key.slice(6);
  return named(chain + "_title") || named(chain) || gameTitle(ids[0]);
}

function catalogue(parent, route) {
  const shell = section(parent, ui(shelfNames[route.mode]), "catalogue", "h2");
  if (route.mode === "home") shell.append(el("p", ui("browseHint"), "intro"));
  if (route.topic === "allTopics") recentSection(shell, route);
  const filters = el("div", undefined, "topics");
  for (const topic of topics) {
    const label = ["allTopics", "dialogue", "collections"].includes(topic) ? topic : "kind." + topic;
    const button = clickButton(ui(label), () => {
      location.hash = libraryUrl(route.mode, {...route, topic, collection: "", page: 1});
    });
    button.setAttribute("aria-pressed", String(topic === route.topic));
    filters.append(button);
  }
  shell.append(filters);
  const list = el("ul", undefined, "shelf-list directory");
  const cards = data.get("collections") || {};
  const idsFor = key => (Object.hasOwn(cards, key) ? cards[key] : []).filter(id => visible(rows[indices.get(id)]));
  let ids;
  if (route.topic === "collections") {
    const current = route.collection;
    if (!Object.hasOwn(cards, current)) {
      const groups = [...new Set([...collectionFeatures, ...Object.keys(cards)])]
        .map(key => ({key, ids: idsFor(key)})).filter(group => group.ids.length);
      shell.append(el("p", ui("shelf.note"), "intro"), list);
      listWithMore(list, groups, ({key, ids}) => {
        const item = el("li");
        const anchor = link(collectionName(key, ids), libraryUrl(route.mode, {...route, collection: key, page: 1}));
        anchor.append(el("span", ui("count").replace("{count}", formatNumber(ids.length)), "term"));
        item.append(anchor);
        return item;
      }, 20, route.page, page => rememberPage(route, page));
      if (!groups.length) shell.append(el("p", ui("noResults"), "quiet"));
      return;
    }
    ids = idsFor(current);
    const heading = el("div", undefined, "collection-title");
    heading.append(link(ui("collections"), libraryUrl(route.mode, {...route, collection: "", page: 1})),
      el("span", "›"), el("h3", collectionName(current, cards[current])));
    shell.append(heading, el("p", ui("shelf.note"), "quiet"));
  } else {
    const picks = ["anomaly.230", "cara.150", "akx.9000", "manifesti.15", "shroud_forged.400"];
    const featured = route.topic === "allTopics" ? picks : [];
    ids = [...new Set([...featured, ...manifest.ids])].filter(id => {
      const row = rows[indices.get(id)];
      return row && visible(row) && topicMatches(row, route.topic);
    });
  }
  shell.append(list);
  listWithMore(list, ids, id => {
    const row = rows[indices.get(id)], item = el("li"), anchor = link(gameTitle(id), nodeUrl(route.mode, id));
    const topic = row.replies.some(slot => slot.length) ? ui("dialogue") : row.categories.map(k => ui("kind." + k)).join(" · ");
    anchor.append(el("span", [topic, id].filter(Boolean).join(" · "), "term"));
    item.append(anchor);
    return item;
  }, 16, route.page, page => rememberPage(route, page));
  if (!ids.length) shell.append(el("p", ui("noResults"), "quiet"));
}

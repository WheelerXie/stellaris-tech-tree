"use strict";

let spoilers = true, goalCatalog;
let searchGeneration = 0, searchTimer;
const suspendedScreens = new Map();
let displayedScreen;
try {
  spoilers = localStorage.getItem("stellaris-event-spoilers") !== "off";
} catch {
  /* Optional on file URLs. */ }

function localizeControls() {
  goalCatalog = null;
  byId("spoiler-label").textContent = ui("spoilers");
  byId("spoilers").checked = spoilers;
  byId("search-keys").textContent = ui("search.keys");
  byId("modes").setAttribute("aria-label", ui("title"));
}

function modeControls(route) {
  const links = modes.map(mode => {
    const a = link(ui(mode === "home" ? "browse" : mode), modeUrl(mode));
    a.dataset.mode = mode;
    if (route.mode === mode) a.setAttribute("aria-current", "page");
    return a;
  });
  byId("modes").replaceChildren(...links);
  byId("event-link").href = modeUrl("home");
  query.placeholder = ui(route.mode === "reverse" ? "searchGoal" : "search");
  byId("query-label").textContent = query.placeholder;
  if (query.value !== route.q) query.value = route.q;
  const directory = route.id ? readRoute(rooms[route.mode].directory || libraryUrl(route.mode)) : route;
  visibility.value = directory.visibility;
  const gated = route.mode === "reverse" && !spoilers;
  query.disabled = gated;
  visibility.hidden = gated || Boolean(route.id);
  byId("lookup-panel").hidden = !route.q || gated;
  detail.hidden = !byId("lookup-panel").hidden;
  detail.dataset.mode = route.mode;
  byId("clear-search").textContent = ui("clearSearch");
  byId("clear-search").href = rooms[route.mode].catalogue || libraryUrl(route.mode, {...route, q: "", page: 1});
}

function clickButton(label, handler, cls = "") {
  const button = el("button", label, cls);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

function lazyDisclosure(label, fill) {
  const body = el("div");
  const fold = disclosure(label, body);
  fold.addEventListener("toggle", () => {
    if (fold.open && !body.hasChildNodes()) fill(body);
  });
  return fold;
}

function listWithMore(list, items, render, limit = pageSize, page = 1, onPage) {
  let count = 0;
  const more = clickButton(ui("more"), () => {
    page++;
    append();
    if (onPage) onPage(page);
  }, "more");
  list.after(more);

  function append() {
    const until = Math.min(items.length, page * limit);
    while (count < until) list.append(render(items[count++]));
    more.hidden = count >= items.length;
  }
  append();
}

function visible(row) {
  const backstage = row.hidden || row.test;
  return visibility.value === "all" || (visibility.value === "backstage" ? backstage : !backstage);
}

function goalLabel(goal) {
  if (goal.index < 0) return gameTitle(goal.id) + (goal.choice ? " · " + buttonTitle(goal.id, goal.choice) : "");
  return factText(factsFor(goal.id)[goal.index]);
}

function goalFold(value) {
  return searchFold(value);
}

function allGoals() {
  if (goalCatalog) return goalCatalog;
  goalCatalog = [];
  rows.forEach((row, index) => {
    const id = manifest.ids[index];
    const goals = factsFor(id).map((fact, i) => ({
      id,
      index: i,
      choice: fact.option
    }));
    goals.push({
      id,
      index: -1,
      choice: 0
    });
    for (const goal of goals) {
      const label = goalLabel(goal);
      const fact = factsFor(id)[goal.index];
      goalCatalog.push({
        ...goal,
        label,
        folded: goalFold(label),
        eventText: goalFold(gameTitle(id)),
        key: goalFold(fact?.value || "")
      });
    }
  });
  return goalCatalog;
}

async function search() {
  if (!pack) return;
  const job = ++searchGeneration,
    route = readRoute(),
    needle = searchQuery(query.value);
  matches = [];
  if (route.mode === "reverse" && spoilers) {
    try {
      outcomeRows = await load("outcomes");
    } catch {
      if (job === searchGeneration) byId("result-status").textContent = ui("loadFailed");
      return;
    }
    if (job !== searchGeneration) return;
    const q = needle.folded;
    for (const goal of allGoals()) {
      const id = goal.id.toLowerCase(),
        row = rows[indices.get(goal.id)];
      if (!q || !visible(row) && id !== needle.id) continue;
      const rank = id === needle.id ? (goal.index < 0 ? 0 : 1) : goal.folded === q ? 0 : goal.folded.includes(q) ? 1 : goal.eventText.includes(
        q) ? 2 : goal.key.includes(q) ? 3 : 6;
      if (rank < 6) matches.push({
        goal,
        rank
      });
    }
  } else if (route.mode !== "reverse") {
    const exact = indices.get(needle.id);
    if (exact !== undefined) matches.push({index: exact, rank: 0});
    else rows.forEach((row, index) => {
      const hit = eventMatch(row, index, needle);
      if (hit) matches.push(hit);
    });
  }
  matches.sort((a, b) => a.rank - b.rank);
  byId("result-status").textContent = route.mode === "reverse" && !spoilers ? ui("showGate") : !matches.length ? ui(
      "noResults") :
    route.mode === "reverse" ? ui("foundGoals") + " · " + formatNumber(matches.length) : ui("count").replace("{count}",
      formatNumber(matches.length));
  drawResults(route);
}

function resultUrl(hit, route) {
  if (hit.goal) return goalUrl(hit.goal);
  return nodeUrl(route.mode, manifest.ids[hit.index], route.mode === "story" && !spoilers ? 0 : hit.choice);
}

// Searching has a shareable address inside the current mode. Editing the term updates
// the same history entry so Back returns to the catalogue or event in one step.
function updateSearch() {
  clearTimeout(searchTimer);
  const route = readRoute();
  if (route.mode === "reverse" && !spoilers) return;
  const q = query.value;
  if (!q.trim()) {
    if (route.q) {
      const url = rooms[route.mode].catalogue || libraryUrl(route.mode, {...route, q: "", page: 1});
      history.replaceState(null, "", url);
      showRoute();
    }
    return;
  }
  const base = route.id ? readRoute(rooms[route.mode].directory || libraryUrl(route.mode)) : route;
  const url = libraryUrl(route.mode, {...base, q, visibility: visibility.value, page: 1});
  if (url !== location.hash) {
    if (route.q) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }
  searchGeneration++;
  routeRequest++;
  const next = readRoute();
  enterRoute(next);
  modeControls(next);
  resultList.replaceChildren();
  matches = [];
  byId("more-results").hidden = true;
  byId("result-status").textContent = ui("loading");
  searchTimer = setTimeout(() => showRoute(), 100);
}

function headings(parent, id, entry, intro = false) {
  const head = el("header");
  const line = el("div", undefined, "heading-line");
  line.append(el("h2", guideNodeTitle(id)), el("span", id, "result-id"));
  head.append(line);
  if (intro && entry) {
    const description = entry.descriptions.map(x => named(x.key)).find(Boolean);
    if (description) {
      const excerpt = description.split(/\n\s*\n/)[0];
      const first = excerpt.match(/^.{12,100}?[。！？.!?](?:\s|$|(?=[^\x00-\x7f]))/u)?.[0] || excerpt;
      head.append(el("p", first.slice(0, 100) + (first.length > 100 ? "…" : ""), "intro"));
    }
  }
  parent.append(head);
}

function textVariants(parent, variants, all = false, eventId = readRoute().id) {
  const meaningful = variants.filter(v => word(v.key));

  function render(item, variant) {
    if (variant.condition) item.append(el("small", conditionText(variant.condition), "term"));
    const translated = named(variant.key, "", eventId);
    item.append(el("p", translated || ui("missingText"), "text-block"));
    if (!translated) item.append(disclosure(ui("evidence"), code(variant.key)));
    for (const name of dynamicParts(word(variant.key))) {
      if (Object.hasOwn(pack.scriptedText, name)) {
        item.append(lazyDisclosure(ui("dynamicText"), body => {
          for (const alt of pack.scriptedText[name]) {
            if (alt.condition) body.append(el("small", conditionText(alt.condition), "term"));
            body.append(el("p", prose(word(alt.key)), "text-block"));
          }
        }));
      }
    }
  }
  if (meaningful.length) render(parent, meaningful[0]);
  if (meaningful.length > 1) {
    const body = el("div");
    meaningful.slice(1).forEach(v => render(body, v));
    parent.append(disclosure(ui("variants") + " · " + (meaningful.length - 1), body, all));
  }
}

function guideRules(parent, rules) {
  for (const rule of rules || []) {
    const result = conditionText(rule.script);
    const label = ui("rule." + rule.kind, ui("conditions"));
    const hints = (rule.hints || []).map(hint => named(hint.key)).filter(hint => hint && !result.includes(hint));
    parent.append(el("span", [label, ...new Set([...hints, hints.length && result === ui("depends") ? "" : result])]
      .filter(Boolean).join(" · "), "term"));
  }
}

function facts(parent, effects, empty = false) {
  const {
    lines,
    unknown,
    state
  } = summarizeEffects(effects);
  const list = el("ul", undefined, "facts"),
    seen = new Set();
  const shared = lines.length && lines.every(line => line.context === lines[0].context) ? lines[0].context : "";
  for (const line of lines) {
    const identity = line.label + "|" + line.context;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const item = el("li");
    item.append(el("span", line.label, line.cost ? "cost fact" : "fact"));
    if (line.context && !shared) item.append(el("small", line.context, "fact-context"));
    list.append(item);
  }
  if (list.childElementCount > 4) {
    const rest = el("ul", undefined, "facts");
    while (list.children.length > 4) rest.append(list.children[4]);
    parent.append(list, disclosure(ui("more") + " · " + rest.children.length, rest));
  } else if (list.childElementCount) parent.append(list);
  if (shared) parent.append(el("small", shared, "fact-context"));
  if (unknown) parent.append(el("small", ui("unknownImpact"), "term"));
  else if (!lines.length && state) parent.append(el("small", ui("systemState"), "term"));
  else if (empty && !lines.length) parent.append(el("span", ui("noDirect"), "quiet"));
}

function edgeCaption(edge) {
  const phaseLabel = ui("phase." + edge.phase, ui("choosePath"));
  return [edge.phase === "option" ? null : phaseLabel, edgeTerms(edge)].filter(Boolean).join(" · ");
}

function compactTiming(edge) {
  const parts = [];
  for (const step of edge.path || []) {
    if (step.chance != null) parts.push(formatNumber(step.chance) + "%");
    else if (step.weight != null) parts.push(ui("weight") + " " + (numeric(step.weight) ? formatNumber(step.weight) : ui(
      "perSave")));
    if (step.condition && (step.kind !== "scope" || /=|^(?:random|every|ordered)_/.test(step.condition))) parts.push(ui(
      "conditional"));
    if (step.kind === "next_rift_stage") parts.push(ui("phase.next_rift_stage"));
  }
  if (edge.delay) parts.push(ui("afterTime").replace("{time}", conditionText(edge.delay)));
  if (edge.phase !== "option") parts.push(ui("phase." + edge.phase, ui("conditional")));
  return [...new Set(parts)].join(" · ");
}

function projectBrief(node) {
  const fields = parseCondition(node.condition || "") || [];
  const duration = fields.find(x => x.key === "days_to_research");
  const crew = fields.find(x => x.key === "requirements")?.children || [];
  const limit = fields.find(x => x.key === "timelimit")?.value;
  const deadline = limit && limit !== "-1" ? ui("timeLimit") + " " + unit(limit) : "";
  const cost = fields.find(x => x.key === "cost")?.value;
  const discipline = fields.find(x => x.key === "tech_department")?.value;
  const field = discipline && named(discipline.replace(/_technology$/, "_research"));
  if (numeric(cost) && Number(cost) > 0 && field && !crew.length &&
      fields.every(x => ["cost", "tech_department", "requirements", "timelimit"].includes(x.key)))
    return [ui("cost") + " " + formatNumber(cost) + " " + field, deadline].filter(Boolean).join(" · ");
  if (duration && crew.length === 2 && crew.some(x => x.key === "shipclass_science_ship" && x.value === "1") &&
    crew.some(x => x.key === "leader" && x.value === "scientist") && !fields.some(x => x.key === "cost" && x.value !==
      "0"))
    return [ui("crewTime").replace("{time}", unit(duration.value)), deadline].filter(Boolean).join(" · ");
  return conditionText(node.condition);
}

function appendix(parent, entry) {
  const footer = el("footer", undefined, "footer-info");
  footer.append(lazyDisclosure(ui("why"), body => {
    if (entry.incoming.length) {
      const list = el("ul", undefined, "rules");
      body.append(list);
      listWithMore(list, entry.incoming, incoming => {
        const item = el("li"),
          key = incoming.from;
        const name = guideNode(key) || indices.has(key) ? guideNodeTitle(key) : ui("source." + incoming.name,
          named(incoming.nameKey, ui("kind." + incoming.kind, ui("kind.source"))));
        item.append(el("span", ui("kind." + incoming.kind, ui("kind.source")) + " · "),
          nodeControl(name, key, incoming.call.option || 0));
        item.append(el("small", edgeCaption(incoming.call), "term"));
        if (incoming.condition) item.append(el("small", conditionText(incoming.condition), "term"));
        return item;
      }, 5);
    } else body.append(el("p", ui("noEntry"), "quiet"));
    guideRules(body, entry.rules);
  }));
  footer.append(lazyDisclosure(ui("evidence"), body => spoilers ? drawEvidence(body, entry) : maskGate(body)));
  parent.append(footer);
}

function topicMatches(row, topic) {
  return topic === "allTopics" || (topic === "dialogue" ? row.replies.some(slot => slot.length) : row.categories.includes(
    topic));
}

function rememberPage(route, page) {
  const url = libraryUrl(route.mode, {...route, page});
  history.replaceState(history.state, "", url);
  enterRoute(readRoute());
  modeControls(readRoute());
}

function maskGate(parent) {
  parent.append(el("p", ui("showGate"), "quiet"), clickButton(ui("spoilers"), () => setSpoilers(true), "action-link"));
}

async function loadEntry(id) {
  const index = indices.get(id);
  if (index === undefined) return null;
  const entries = await load("event/" + Math.floor(index / manifest.shardSize));
  return entries[index % manifest.shardSize];
}

// Reverse lookup keeps the selected ending and its route on screen while a step is inspected.
function inspectStep(label, id, choice) {
  const fold = lazyDisclosure(label, fill);
  fold.className = "step-inspection";
  return fold;

  async function fill(body) {
    body.replaceChildren(el("span", ui("loading"), "quiet"));
    try {
      const entry = await loadEntry(id);
      body.replaceChildren();
      if (entry) {
        const option = entry.options[choice - 1];
        textVariants(body, option ? option.names : entry.descriptions, false, id);
        if (option) {
          guideRules(body, option.rules);
          textVariants(body, option.replies, false, id);
          facts(body, option.effects, true);
        } else {
          guideRules(body, entry.rules);
          facts(body, entry.immediate);
        }
      } else {
        const node = guideNode(id);
        if (!node) { body.append(el("span", ui("uncertain"))); return; }
        body.append(el("strong", ui("kind." + node.kind, ui("kind.source"))));
        if (node.condition) body.append(el("p", projectBrief(node)));
        const list = el("ul", undefined, "rules");
        body.append(list);
        listWithMore(list, node.edges, edge => el("li", [edgeCaption(edge), edge.state || !edge.target ?
          ui(edge.state === "none" ? "noFollow" : "uncertain") : guideNodeTitle(edge.target)].filter(Boolean).join(" · ")), 5);
      }
      body.append(el("small", id, "source"));
    } catch {
      body.replaceChildren(el("span", ui("loadFailed")), clickButton(ui("retry"), () => fill(body)));
    }
  }
}

function nodeControl(label, id, choice = 0, fromChoice) {
  const route = readRoute();
  return route.mode === "reverse" ? inspectStep(label, id, choice) :
    link(label, nextNodeUrl(route, id, choice, fromChoice));
}

function sourceLink(id, choice = 0) {
  return nodeControl(choice ? buttonTitle(id, choice) : guideNodeTitle(id), id, choice);
}

function pageNavigation(parent, route) {
  const nav = el("nav", undefined, "crumbs");
  nav.setAttribute("aria-label", ui("navigation"));
  const url = currentPage.returnList || libraryUrl(route.mode), list = readRoute(url);
  if (list.q) nav.append(link(ui("backToResults"), url));
  else if (list.mode === "home") nav.append(link(ui("browse"), url));
  const shelf = list.mode === route.mode && !list.q ? url : rooms[route.mode].catalogue || libraryUrl(route.mode);
  nav.append(link(ui(shelfNames[route.mode]), shelf));
  if (route.mode === "reverse" && route.goal !== null && route.origin && indices.has(route.origin))
    nav.append(link(ui("fromHere"), eventUrl(route.origin, "reverse", route.first)));
  if (route.mode === "quick" && route.trail.length) {
    const [id, choice, view] = route.trail.at(-1);
    const back = nodeUrl(route.mode, id, choice, route.trail.slice(0, -1), view === "follow" ? view : "");
    const label = choice ? buttonTitle(id, choice) : guideNodeTitle(id);
    nav.append(link(ui("backStep") + " · " + label, back));
  } else if (route.mode === "quick" && route.view === "follow") {
    nav.append(link(ui("compare"), nodeUrl("quick", route.id, route.choice)));
  }
  parent.append(nav);
}

function drawQuickActivity(route) {
  const node = graph[route.id];
  headings(detail, route.id);
  const panel = section(detail, ui("kind." + node.kind, ui("kind.source")), "common");
  if (node.condition) panel.append(el("p", projectBrief(node)));
  if (!spoilers) { maskGate(panel); return; }
  if (!node.edges.length) { panel.append(el("p", ui("noFollow"), "quiet")); return; }
  const next = section(detail, ui("later"), "");
  const list = el("ul", undefined, "previews");
  next.append(list);
  listWithMore(list, node.edges, edge => {
    const item = el("li");
    if (edgeCaption(edge)) item.append(el("span", edgeCaption(edge), "probability"));
    if (edge.state || !edge.target) item.append(el("span", ui(edge.state === "none" ? "noFollow" : "uncertain")));
    else item.append(nodeControl(guideNodeTitle(edge.target), edge.target));
    return item;
  }, 8);
}

function outcomeLink(goal, origin, first) {
  const li = el("li");
  const a = link(goalLabel(goal), goalUrl(goal, origin, first));
  const fact = factsFor(goal.id)[goal.index];
  a.append(el("span", [goal.index < 0 ? ui("arrive") : ui("phase." + fact.phase), gameTitle(goal.id),
    goal.choice ? buttonTitle(goal.id, goal.choice) : "", fact?.conditional ? ui("conditional") : ""
  ].filter(Boolean).join(" · "), "term"));
  li.append(a);
  return li;
}

function fullChain(parent, entry, choice, open = false) {
  const fold = lazyDisclosure(ui("previewMore"), body => drawChain(body, entry, choice));
  parent.append(fold);
  fold.open = open;
}

function drawReachable(entry, route) {
  headings(detail, entry.id);
  if (!spoilers) {
    maskGate(detail);
    return;
  }
  if (route.choice) detail.append(el("p", buttonTitle(entry.id, route.choice), "intro"));
  const reach = reachableResults(entry.id, route.choice);
  const panel = section(detail, ui("fromHere"), "");
  const list = el("ul", undefined, "goal-list");
  panel.append(list);
  listWithMore(list, reach.results, goal => outcomeLink(goal, entry.id, route.choice), 18);
  if (!reach.results.length) panel.append(el("p", ui("noEndings"), "quiet"));
  if (reach.model.unknown.length) panel.append(el("p", ui("uncertain") + " · " + formatNumber(reach.model.unknown.length),
    "term"));
  if (reach.model.loops.length) panel.append(el("p", ui("loops") + " · " + formatNumber(reach.model.loops.length),
    "term"));
  fullChain(detail, entry, route.choice, route.view === "chain");
}

function routeCosts(parent, id, choice, skip) {
  for (const fact of factsFor(id)) {
    if (fact === skip || fact.option !== choice || fact.kind !== "resource" || !numeric(fact.amount) || Number(fact
        .amount) >= 0) continue;
    parent.append(el("small", [fact.conditional ? ui("conditional") : "", factText(fact)].filter(Boolean).join(" · "),
      "term cost"));
  }
}

function home(route) {
  if (route.mode !== "reverse") { catalogue(detail, route); return; }
  detail.append(el("h2", ui("outcomeShelf")));
  recentSection(detail, route);
  const list = el("ul", undefined, "goal-list");
  detail.append(list);
  const seen = new Set();
  for (const goal of allGoals()) {
    const fact = factsFor(goal.id)[goal.index];
    if (!fact || !visible(rows[indices.get(goal.id)]) || seen.has(fact.kind)) continue;
    seen.add(fact.kind);
    list.append(outcomeLink(goal, "", 0));
    if (seen.size >= 8) break;
  }
  if (!seen.size) detail.append(el("p", ui("noResults"), "quiet"));
}

async function showRoute(focus = false) {
  const request = ++routeRequest;
  clearTimeout(searchTimer);
  searchGeneration++;
  if (!pack) return;
  const route = readRoute();
  // Keep at most one detail screen per mode, including open steps and expanded branches.
  if (displayedScreen && displayedScreen.mode !== route.mode) {
    const content = document.createDocumentFragment();
    content.append(...detail.childNodes);
    suspendedScreens.set(displayedScreen.mode, {...displayedScreen, content, scroll: window.scrollY});
  }
  displayedScreen = null;
  enterRoute(route);
  modeControls(route);
  const saved = suspendedScreens.get(route.mode);
  suspendedScreens.delete(route.mode);
  const resume = saved && saved.hash === currentPage.hash && saved.returnList === currentPage.returnList &&
    saved.language === language && saved.spoilers === spoilers;
  const panel = detail.hidden ? byId("lookup-panel") : detail;
  panel.setAttribute("aria-busy", "true");
  detail.replaceChildren();
  document.title = ui(shelfNames[route.mode]) + " · " + ui("title");
  let rendered = false;
  try {
    if (resume) {
      detail.append(saved.content);
      document.title = saved.title;
      rendered = true;
      return;
    }
    if (route.mode === "reverse" && !spoilers) {
      if (route.id) pageNavigation(detail, route);
      detail.append(el("h2", ui("reverse")));
      maskGate(detail);
      return;
    }
    if (route.q) {
      renderCount = pageSize * route.page;
      resultList.replaceChildren();
      byId("result-status").textContent = ui("loading");
      byId("more-results").hidden = true;
      await search();
      if (request === routeRequest) document.title = route.q + " · " + ui(shelfNames[route.mode]);
      return;
    }
    detail.append(el("p", ui("loading"), "quiet"));
    if (!route.id) {
      if (route.mode === "reverse") outcomeRows = await load("outcomes");
      else if (route.topic === "collections") await load("collections");
      if (request !== routeRequest) return;
      detail.replaceChildren();
      home(route);
      return;
    }
    const index = indices.get(route.id);
    const compact = route.mode === "quick" && route.view !== "follow" && index !== undefined;
    const [entry, network, rewards, preview] = await Promise.all([
      loadEntry(route.id),
      !compact && (index !== undefined || route.id.includes(":")) ? load("graph") : null,
      route.mode === "reverse" && index !== undefined ? load("outcomes") : null,
      compact ? load("preview/" + Math.floor(index / manifest.shardSize)) : null
    ]);
    if (request !== routeRequest) return;
    if (network) graph = network;
    if (rewards) outcomeRows = rewards;
    if (preview) quickGuide = preview;
    detail.replaceChildren();
    if (!entry || route.choice > entry.options.length) route.choice = 0;
    pageNavigation(detail, route);
    if (!Object.hasOwn(network || preview?.nodes || {}, route.id) ||
      index !== undefined && entry?.id !== route.id || !entry && route.mode === "reverse") {
      detail.append(el("p", ui("unknownEvent") + " · " + route.id));
      return;
    }
    document.title = guideNodeTitle(route.id) + " · " + ui(route.mode);
    if (route.mode === "story") await drawStory(entry, route);
    else if (route.mode === "reverse" && route.goal !== null) await drawGoal(entry, route);
    else if (route.mode === "reverse") drawReachable(entry, route);
    else if (!entry) drawQuickActivity(route);
    else if (route.view === "follow") {
      headings(detail, entry.id);
      if (spoilers) drawChain(detail, entry, route.choice);
      else maskGate(detail);
    } else await drawQuick(entry, route.choice);
    rendered = true;
  } catch (error) {
    if (request !== routeRequest) return;
    byId("lookup-panel").hidden = true;
    detail.hidden = false;
    detail.replaceChildren();
    if (route.id) pageNavigation(detail, route);
    detail.append(el("p", ui("loadFailed")), clickButton(ui("retry"), () => showRoute()));
    console.error(error);
  } finally {
    if (request === routeRequest) {
      if (rendered) updateRecent(currentPage.hash);
      if (rendered) displayedScreen = {mode: route.mode, hash: currentPage.hash, returnList: currentPage.returnList,
        language, spoilers, title: document.title};
      detail.removeAttribute("aria-busy");
      byId("lookup-panel").removeAttribute("aria-busy");
      const row = route.mode === "quick" && route.view !== "follow" && route.choice ? byId("choice-" + route.choice) : null;
      const chapter = route.mode === "story" && detail.querySelector("[data-story-current]");
      if (focus) {
        const selected = !route.id && (history.state?.listItem || rooms[route.mode].focus?.[currentPage.hash]);
        const scope = detail.hidden ? byId("lookup-panel") : detail;
        const item = selected && [...scope.querySelectorAll("a[href]")].find(a => a.getAttribute("href") === selected);
        (item || scope).focus({preventScroll: true});
        if (resume) window.scrollTo(0, saved.scroll);
        else if (chapter) chapter.scrollIntoView({block: "start"});
        else if (item || row) (item || row).scrollIntoView({block: "nearest"});
        else window.scrollTo(0, 0);
      } else if (row) row.scrollIntoView({block: "nearest"});
    }
  }
}

function setSpoilers(on) {
  spoilers = on;
  byId("spoilers").checked = on;
  try {
    localStorage.setItem("stellaris-event-spoilers", on ? "on" : "off");
  } catch {
    /* Works without persistence. */ }
  showRoute();
}

async function start() {
  [manifest, rows] = await Promise.all([load("manifest"), load("search")]);
  if (manifest.schemaVersion !== 3 || manifest.ids.length !== rows.length) throw new Error("Event index version");
  indices = new Map(manifest.ids.map((id, i) => [id, i]));
  restoreRecent();
  byId("game-version").textContent = "Stellaris " + manifest.gameVersion + (manifest.gameChecksum ? " (" + manifest
    .gameChecksum + ")" : "");
  languageSelect.replaceChildren(...manifest.locales.map(({
    name,
    code
  }) => new Option(name, code)));
  await setLanguage(preferredLanguage(), false);
  languageSelect.disabled = visibility.disabled = false;
}

languageSelect.addEventListener("change", () => setLanguage(languageSelect.value, true));
byId("spoilers").addEventListener("change", event => setSpoilers(event.target.checked));
query.addEventListener("input", event => { if (!event.isComposing) updateSearch(); });
query.addEventListener("compositionend", updateSearch);
visibility.addEventListener("change", () => {
  const route = readRoute();
  const base = route.id ? readRoute(rooms[route.mode].directory || libraryUrl(route.mode)) : route;
  location.hash = libraryUrl(route.mode, {...base, visibility: visibility.value, page: 1});
});
byId("more-results").addEventListener("click", () => {
  const route = readRoute();
  rememberPage(route, route.page + 1);
  renderCount += pageSize;
  drawResults(readRoute());
});
byId("search-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!query.value.trim()) return;
  clearTimeout(searchTimer);
  if (query.value !== readRoute().q) updateSearch();
  clearTimeout(searchTimer);
  const hash = location.hash;
  await showRoute();
  if (location.hash !== hash || byId("lookup-panel").hidden) return;
  const hit = automaticHit(matches);
  if (hit) location.hash = resultUrl(hit, readRoute());
  else resultList.querySelector("a")?.focus();
});
resultList.addEventListener("keydown", event => {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (!["ArrowUp", "ArrowDown", "Escape"].includes(event.key)) return;
  event.preventDefault();
  const links = [...resultList.querySelectorAll("a[data-event-result]")];
  const next = links.indexOf(event.target.closest("a")) + (event.key === "ArrowDown" ? 1 : -1);
  if (event.key === "Escape" || next < 0) query.focus();
  else if (next >= links.length && !byId("more-results").hidden) byId("more-results").focus();
  else links[next]?.focus();
});
query.addEventListener("keydown", event => {
  if (event.isComposing) return;
  if (event.key === "ArrowDown" && !byId("lookup-panel").hidden) {
    event.preventDefault();
    resultList.querySelector("a")?.focus();
  } else if (event.key === "Escape" && readRoute().q) {
    event.preventDefault();
    location.hash = byId("clear-search").getAttribute("href");
  }
});
document.addEventListener("click", event => {
  const mode = event.target.closest("#modes a");
  if (mode && !event.ctrlKey && !event.metaKey && !event.shiftKey && mode.hash !== location.hash)
    requestedMode = mode.dataset.mode;
  const anchor = event.target.closest(".shelf-list a, .goal-list a, #results a");
  if (!anchor || !currentPage || currentPage.route.id || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const item = anchor.getAttribute("href");
  // Keep just the last selected item for each directory or query.
  rooms[currentPage.route.mode].focus = {[currentPage.hash]: item};
  history.replaceState({...history.state, eventRooms: rooms, listItem: item}, "");
});
window.addEventListener("hashchange", () => showRoute(true));
start().catch(error => {
  detail.replaceChildren(el("p", ui("loadFailed", "Could not load event data.")));
  console.error(error);
});

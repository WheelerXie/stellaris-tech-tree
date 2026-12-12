"use strict";

// Store distance, not a single predecessor. Several choices (including ones with
// different costs) can lead to the very same event and must stay independently selectable.
function plannerEdgePossible(edge) {
  return !edge.path?.some(step => step.chance === 0);
}

function reversePaths(target) {
  const incoming = makeIncoming();
  const distance = new Map([[target, 0]]);
  const queue = [target], roots = [], activities = [];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    const callers = (incoming.get(id) || []).filter(({from, edge}) =>
      plannerEdgePossible(edge) && !/^\s*trigger\s*=\s*\{\s*always\s*=\s*no\s*\}\s*$/i.test(graph[from]?.condition || ""));
    if (id !== target) {
      if (!callers.length) roots.push(id);
      if (["anomaly", "archaeology", "contact", "rift", "situation"].includes(graph[id]?.kind)) activities.push(id);
    }
    for (const {from} of callers) {
      if (distance.has(from)) continue;
      distance.set(from, distance.get(id) + 1);
      queue.push(from);
    }
  }
  const direct = (incoming.get(target) || []).map(hop => hop.from).filter(id => id !== target && distance.has(id));
  const starts = [...new Set([...activities, ...roots, ...direct])];
  return {distance, starts, target};
}

function plannerEdges(id, option) {
  return graph[id].edges.filter(edge => plannerEdgePossible(edge) && (!edge.option || edge.option === option));
}

function plannerLoadPicks(origin, first) {
  const picks = new Map();
  if (first) picks.set(origin, {option: first});
  const saved = history.state?.eventPlan;
  if (saved?.hash === location.hash) {
    for (const [id, option, index] of saved.picks) {
      if (graph[id]?.edges) picks.set(id, {option, edge: graph[id].edges[index]});
    }
  }
  return picks;
}

function plannerSavePicks(picks) {
  const eventPlan = {
    hash: location.hash,
    picks: Array.from(picks, ([id, pick]) => [id, pick.option, graph[id].edges.indexOf(pick.edge)])
  };
  history.replaceState({...history.state, eventPlan}, "");
}

function plannerCandidates(id, paths, seen) {
  const choices = graph[id].choices || [];
  const numbers = choices.length ? choices.map((_, i) => i + 1) : [0];
  const costs = factsFor(id).filter(f => f.kind === "resource" && Number(f.amount) < 0);
  return numbers.map(option => {
    const edges = plannerEdges(id, option);
    const usable = edges.filter(edge => !edge.state && paths.distance.has(edge.target));
    const forward = usable.filter(edge => !seen.has(edge.target));
    const next = (forward.length ? forward : usable).reduce((best, edge) =>
      !best || paths.distance.get(edge.target) < paths.distance.get(best.target) ? edge : best, null);
    return {option, edges, next, cost: costs.some(f => f.option === option), rules: choices[option - 1] || []};
  });
}

// Simulate one path at a time. The reverse breadth-first search bounds work by
// graph size; a player's detour can revisit a vertex, but never expands a cycle.
function simulatePlan(paths, origin, picks = new Map()) {
  const steps = [], seen = new Set();
  if (!paths.distance.has(origin)) return {steps, status: "unreachable"};
  let id = origin;
  while (id !== paths.target) {
    if (seen.has(id)) return {steps, status: "loop", id};
    seen.add(id);
    const alternatives = plannerCandidates(id, paths, seen);
    const pick = picks.get(id);
    const available = alternatives.filter(alt => alt.next && !seen.has(alt.next.target));
    const rank = alt => 4 * paths.distance.get(alt.next.target) + (alt.cost ? 2 : 0) + (alt.rules.length ? 1 : 0);
    const selected = alternatives.find(alt => alt.option === pick?.option) ||
      available.reduce((best, alt) => !best || rank(alt) < rank(best) ? alt : best, null) ||
      alternatives.find(alt => alt.next) || alternatives[0];
    const edge = selected.edges.includes(pick?.edge) ? pick.edge : selected.next || selected.edges[0];
    steps.push({id, selected, alternatives, edge});
    if (!edge || edge.state || !paths.distance.has(edge.target))
      return {steps, status: edge?.state === "unknown" ? "uncertain" : "diverted"};
    id = edge.target;
  }
  return {steps, status: "arrive", id};
}

function plannerTotals(plan, goal) {
  const costs = new Map();
  let days = 0, random = 0, variable = false, risks = 0;
  function addCosts(id, option, includeAfter) {
    for (const fact of factsFor(id)) {
      if (fact.kind !== "resource" || (fact.option && fact.option !== option) ||
        fact.phase === "abort" || fact.phase === "after" && !includeAfter) continue;
      if (!numeric(fact.amount) || /\b(?:min|max|factor)\s*=/.test(fact.script || "")) {
        variable = true;
        continue;
      }
      if (Number(fact.amount) >= 0) continue;
      if (fact.conditional) variable = true;
      else costs.set(fact.value, (costs.get(fact.value) || 0) - Number(fact.amount));
    }
  }
  for (const {id, selected, edge} of plan.steps) {
    const scheduled = edge?.phase === "immediate";
    addCosts(id, scheduled ? 0 : selected.option, !scheduled);
    if (!edge) continue;
    if (edge.path?.some(step => step.chance != null && step.chance < 100 || step.weight != null && step.chance == null))
      risks++;
    if (edge.delay) {
      const fixed = /^\s*days\s*=\s*(\d+)(?:\s+random\s*=\s*(\d+))?\s*$/.exec(edge.delay);
      if (fixed) {
        days += Number(fixed[1]);
        random += Number(fixed[2] || 0);
      }
    }
  }
  if (plan.status === "arrive") addCosts(goal.id, goal.choice, goal.phase === "after");
  return {costs, days, random, risks, variable};
}

function plannerSummary(parent, plan, goal, compare = false) {
  const {costs, days, random, risks, variable} = plannerTotals(plan, goal);
  const panel = el("div", undefined, "plan-summary");
  if (!compare) panel.setAttribute("role", "status");
  const label = plan.status === "arrive" ? ui("planner.selectedRoute") :
    plan.status === "diverted" ? ui("planner.diverted") : ui(plan.status);
  if (!compare || plan.status !== "arrive")
    panel.append(el("strong", label, plan.status === "arrive" ? "fact" : "cost"));
  if (!costs.size && !variable) panel.append(el("span", ui("planner.noFixed"), "term"));
  for (const [resource, amount] of costs)
    panel.append(el("span", "−" + formatNumber(amount) + " " + named(resource, resource), "cost"));
  if (days || random) panel.append(el("span", ui("delay") + " · " +
    (random ? unit(days) + " – " + unit(days + random) : unit(days)), "probability"));
  if (risks) panel.append(el("span", ui("chanceStep") + " × " + risks, "probability"));
  if (variable) panel.append(el("span", ui("perSave"), "term"));
  parent.append(panel);
  if (!compare) parent.append(el("p", ui("planner.caveat"), "quiet"));
}

function plannerStarts(parent, goal, paths, route) {
  const form = el("form", undefined, "plan-start");
  const label = el("label", ui("planner.start"));
  const input = el("input");
  input.type = "search";
  input.id = "plan-start-input";
  input.autocomplete = "off";
  input.placeholder = ui("planner.placeholder");
  label.htmlFor = input.id;
  const results = el("div", undefined, "plan-search-hits");
  results.setAttribute("aria-live", "polite");
  const submit = el("button", ui("planner.apply"));
  submit.type = "submit";
  form.append(label, input, submit);
  const choices = el("div", undefined, "plan-presets");
  const suggested = [...paths.starts];
  if (route.origin) {
    input.value = route.origin;
  }
  if (suggested.length > 1 || suggested.length && route.origin) {
    const display = id => link(guideNodeTitle(id) + " · " + id, goalUrl(goal, id));
    choices.append(lazyDisclosure(ui("otherEntrances") + " · " + suggested.length, body => {
      const list = el("div", undefined, "plan-search-hits");
      body.append(list);
      listWithMore(list, suggested, display, 8);
    }));
  }
  parent.append(form, results, choices);
  let searchIndex;
  function searchStarts() {
    const q = normalized(input.value);
    results.replaceChildren();
    if (!q) return [];
    if (!searchIndex) searchIndex = Object.keys(graph).map(id => ({
      id, key: id.toLowerCase(), title: normalized(guideNodeTitle(id))
    }));
    const hits = searchIndex.filter(item => item.key.includes(q) || item.title.includes(q));
    const score = item => item.key === q ? 0 : item.title === q ? 1 : paths.distance.has(item.id) ? 2 : 3;
    hits.sort((a, b) => score(a) - score(b));
    if (!hits.length) results.append(el("small", ui("noResults"), "term"));
    else {
      const list = el("div", undefined, "plan-search-hits");
      results.append(list);
      listWithMore(list, hits, item => {
        const a = link(guideNodeTitle(item.id) + " · " + item.id, goalUrl(goal, item.id));
        if (!paths.distance.has(item.id)) a.append(el("small", ui("planner.noRoute"), "term"));
        return a;
      }, 6);
    }
    return hits;
  }
  input.addEventListener("input", searchStarts);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const hits = searchStarts();
    if (!hits.length) return;
    const value = normalized(input.value);
    if (hits.length === 1 || hits[0].key === value || hits[0].title === value && hits[1].title !== value)
      location.hash = goalUrl(goal, hits[0].id);
    else results.querySelector("a")?.focus();
  });
}

function plannerOptionFacts(button, id, option) {
  const facts = factsFor(id);
  const lines = new Set();
  for (const fact of facts) {
    if (fact.option !== option || !["resource", "modifier", "deposit"].includes(fact.kind)) continue;
    const label = factText(fact);
    if (label) lines.add([fact.conditional && ui("conditional"), label].filter(Boolean).join(" · "));
  }
  for (const added of facts.filter(f => f.phase === "immediate" && f.command === "add_modifier")) {
    const removals = facts.filter(f => f.command === "remove_modifier" && f.value === added.value);
    if (removals.length && !removals.some(f => !f.option || f.option === option))
      lines.add([added.conditional && ui("conditional"), ui("planner.keep"), named(added.value, ui("kind.modifier"))]
        .filter(Boolean).join(" · "));
  }
  if (lines.size) button.append(el("small", [...lines].join(" · "), "plan-effects"));
}

function plannerChoiceButtons(li, step, choose, compare, goal) {
  const {id, alternatives, selected} = step;
  if (!selected.option) return;
  if (step.edge?.phase === "immediate" && !graph[id].edges.some(edge => edge.phase === "option")) return;
  if (alternatives.length === 1) {
    li.append(sourceLink(id, selected.option));
    guideRules(li, selected.rules);
    routeCosts(li, id, selected.option);
    return;
  }
  const paths = alternatives.filter(alt => alt.next);
  const together = paths.length > 1 && paths.every(alt => alt.next.target === paths[0].next.target);
  const heading = paths.length === 1 ? ui("planner.key") : together ? ui("planner.merge") : ui("planner.alternatives");
  li.append(el("p", heading.replace("{count}", formatNumber(paths.length)), "plan-key"));
  const buttons = el("div", undefined, "plan-options");
  li.append(buttons);
  listWithMore(buttons, alternatives, alt => {
    const title = alt.option + ". " + buttonTitle(id, alt.option);
    const button = clickButton(title, () => choose({option: alt.option}), "plan-option");
    button.dataset.option = alt.option;
    button.setAttribute("aria-pressed", String(alt === selected));
    if (alt.cost) button.classList.add("plan-cost");
    plannerOptionFacts(button, id, alt.option);
    guideRules(button, alt.rules);
    if (!alt.next) button.append(el("small", ui("planner.noRoute"), "plan-away"));
    else {
      const next = alt === selected ? step.edge : alt.next;
      if (!together || next !== alt.next || next.delay !== paths[0].next.delay ||
          next.path?.some(p => p.weight != null || p.chance != null)) {
        const title = next.state ? ui(next.state === "none" ? "noFollow" : "uncertain") : guideNodeTitle(next.target);
        button.append(el("small", [title, compactTiming(next)].filter(Boolean).join(" · "), "plan-next"));
      }
    }
    return button;
  }, 8, Math.ceil(selected.option / 8));
  if (paths.length > 1) {
    li.append(lazyDisclosure(ui("routes") + " · " + ui("compare"), body => {
      const list = el("div", undefined, "plan-compare");
      body.append(list);
      listWithMore(list, paths, alt => {
        const item = el("div");
        item.append(clickButton(alt.option + ". " + buttonTitle(id, alt.option), () => choose({option: alt.option})));
        plannerSummary(item, compare(alt.option), goal, true);
        return item;
      }, 6);
    }));
  }
  li.append(inspectStep(ui("planner.inspect") + " · " + buttonTitle(id, selected.option), id, selected.option));
}

function plannerCaption(edge) {
  return [edge.phase === "option" ? "" : ui("phase." + edge.phase, ui("conditional")), edgeTerms(edge)]
    .filter(Boolean).join(" · ");
}

function plannerCondition(parent, node) {
  if (!node.condition) return;
  const condition = node.kind === "project" ? projectBrief(node) : conditionText(node.condition);
  if (!condition) return;
  const text = el("span", condition, "term");
  // Keep the route legible when a trigger contains a long nested expression.
  if (node.kind !== "project" && (condition.length > 80 || condition.includes(ui("depends"))))
    parent.append(disclosure(ui("rule.trigger"), text));
  else parent.append(text);
}

function plannerBranches(li, step, choose, paths) {
  const {selected, edge} = step;
  if (!edge) {
    li.append(el("small", ui("noFollow"), "term"));
    return;
  }
  const caption = plannerCaption(edge);
  if (caption.length > 100) li.append(disclosure(compactTiming(edge) || ui("conditional"), el("span", caption, "term")));
  else if (caption) li.append(el("span", caption, "probability"));
  if (selected.edges.length < 2) return;
  // An on_action can dispatch hundreds of unrelated events in parallel. Only
  // show alternatives to this roll or calls with a path to the chosen target.
  const other = selected.edges.filter(e => e !== edge && (graph[step.id].kind !== "action" ||
    paths.distance.has(e.target) || edge.phase === "random_events" && e.phase === edge.phase));
  if (!other.length) return;
  li.append(lazyDisclosure(ui("planner.simulate") + " · " + other.length, body => {
    const list = el("div", undefined, "plan-options");
    body.append(list);
    listWithMore(list, other, branch => {
      const title = branch.state || !branch.target ? ui(branch.state === "none" ? "noFollow" : "uncertain") :
        guideNodeTitle(branch.target);
      const button = clickButton(title, () => choose({option: selected.option, edge: branch}), "plan-option");
      button.append(el("small", plannerCaption(branch), "plan-next"));
      return button;
    }, 6);
  }));
}

function plannerEnd(goal, entry) {
  const end = el("li", undefined, "plan-end");
  end.append(sourceLink(goal.id));
  if (goal.choice) {
    end.append(sourceLink(goal.id, goal.choice));
    guideRules(end, entry.options[goal.choice - 1]?.rules);
    routeCosts(end, goal.id, goal.choice, factsFor(goal.id)[goal.index]);
  }
  plannerCondition(end, graph[goal.id]);
  const fact = factsFor(goal.id)[goal.index];
  if (fact) {
    const result = effectAt(entry, fact);
    end.append(el("strong", ui("phase." + fact.phase) + " · " + factText(result?.effect || fact), "fact"));
    for (const effect of result?.context || []) {
      if (effect.chance != null) end.append(el("span", formatNumber(effect.chance) + "%", "probability"));
      else if (effect.weight != null) end.append(el("span", ui("weight") + " " +
        (numeric(effect.weight) ? formatNumber(effect.weight) : ui("perSave")), "probability"));
      if (effect.condition) end.append(el("small", conditionText(effect.condition), "term"));
      if (effect.kind === "scope" && scopeText(effect.value)) end.append(el("small", scopeText(effect.value), "term"));
    }
  }
  return end;
}

function drawGoal(entry, route) {
  if (!spoilers) { maskGate(detail); return; }
  const fact = factsFor(entry.id)[route.goal];
  if (route.goal !== -1 && !fact) { detail.append(el("p", ui("noResults"), "quiet")); return; }
  const target = stateOf(route.at || entry.id, route.origin);
  const atChoice = target.key === entry.id && entry.options[target.option - 1] ? target.option : 0;
  const goal = {
    id: entry.id, index: route.goal, choice: fact?.option || atChoice || route.choice, phase: fact?.phase
  };
  const head = el("header");
  const label = goalLabel(goal), title = gameTitle(entry.id);
  head.append(el("h2", label), el("p", label === title ? entry.id : title + " · " + entry.id, "intro"));
  detail.append(head);
  const paths = reversePaths(entry.id);
  const origin = route.origin || paths.starts[0] || entry.id;
  const picks = plannerLoadPicks(origin, route.first);
  const panel = section(detail, ui("howTo"), "plan");
  plannerStarts(panel, goal, paths, route);
  const routePanel = el("div");
  panel.append(routePanel);

  function update(focusId) {
    const plan = simulatePlan(paths, origin, picks);
    routePanel.replaceChildren();
    if (plan.status === "unreachable" || origin === goal.id && route.first && goal.choice && route.first !== goal.choice) {
      routePanel.append(el("p", ui("planner.noRoute"), "cost"), link(ui("planner.reset"), goalUrl(goal)));
      return;
    }
    if (!route.origin && !paths.starts.length) routePanel.append(el("small", ui("noEntry"), "term"));
    if (plan.steps.length) plannerSummary(routePanel, plan, goal);
    if (picks.size) routePanel.append(clickButton(ui("planner.reset"), () => {
      picks.clear();
      plannerSavePicks(picks);
      update();
    }));
    const list = el("ol", undefined, "path plan-steps");
    routePanel.append(list);
    const page = 1 + Math.floor(Math.max(0, plan.steps.findIndex(s => s.id === focusId)) / 12);
    let anchor;
    listWithMore(list, [...plan.steps, null], step => {
      if (!step) {
        if (plan.status === "arrive") return plannerEnd(goal, entry);
        const end = el("li", undefined, "plan-end");
        const targetId = plan.steps.at(-1)?.edge?.target;
        if (targetId && graph[targetId]) end.append(sourceLink(targetId));
        end.append(el("strong", plan.status === "loop" ? ui("loop") :
          plan.status === "uncertain" ? ui("uncertain") : ui("planner.noRoute"), "cost"));
        return end;
      }
      const {id, edge} = step;
      const li = el("li");
      li.append(sourceLink(id));
      plannerCondition(li, graph[id]);
      function select(pick) {
        picks.set(id, pick);
        plannerSavePicks(picks);
        update(id);
      }
      const compare = option => simulatePlan(paths, origin, new Map(picks).set(id, {option}));
      plannerChoiceButtons(li, step, select, compare, goal);
      plannerBranches(li, step, select, paths);
      if (focusId === id) anchor = li.querySelector('[aria-pressed="true"]') || li.querySelector("summary");
      if (edge?.state === "unknown") li.append(el("small", ui("uncertain"), "term"));
      return li;
    }, 12, page);
    anchor?.focus({preventScroll: true});
    anchor?.scrollIntoView({block:"nearest"});
  }
  update();
  if (!route.origin) detail.append(link(ui("fromHere"), eventUrl(entry.id, "reverse", goal.choice), "quiet-link"));
  appendix(detail, entry);
}

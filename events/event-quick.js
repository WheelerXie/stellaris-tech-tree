"use strict";

// The graph is a flat list of calls. The effect tree is authoritative for rolls:
// two calls in one branch share a draw, and an empty branch has no outgoing edge.
function quickOutcomes(effects, edges) {
  let cursor = 0;

  function partition(items, rolled = false) {
    const calls = [], rolls = [];
    function visit(item, context) {
      if (item.kind === "tooltip" || item.chance === 0) return null;
      if (item.kind === "random") {
        const branches = [];
        for (const branch of item.children || []) {
          if (branch.chance === 0) continue;
          const { chance, weight, condition } = branch;
          const result = partition(branch.kind === "no-event" ? [branch] : branch.children || [], true);
          branches.push({ chance, weight, condition, ...result });
        }
        if (branches.length) rolls.push({ context, branches });
        return null;
      }

      // Match EventOutcomes.Links in pre-order. Keep the catalog's resolved
      // targets and any conditional paths inside the branch we are displaying.
      const linked = item.target != null || ["unresolved", "no-event"].includes(item.kind);
      if (linked) {
        const edge = edges[cursor++] || { state: "unknown" };
        if (item.kind !== "no-event") {
          const path = edge.path || [];
          const lastDraw = rolled ? path.findLastIndex(x => x.weight != null || x.chance != null) : -1;
          calls.push({ ...edge, path: path.slice(lastDraw + 1) });
        }
      }
      if (!item.children?.length) return linked || wrapperKinds.has(item.kind) ? null : item;
      const { kind, value, condition } = item;
      const next = context.concat({ kind, value, condition });
      const children = item.children.map(child => visit(child, next)).filter(Boolean);
      if (linked || wrapperKinds.has(kind) && !children.length) return null;
      return { ...item, children };
    }
    const direct = items.map(it => visit(it, [])).filter(Boolean);
    return { direct, calls, rolls };
  }

  const result = partition(effects);
  // Some activity transitions come from the catalog rather than an effect.
  result.calls.push(...edges.slice(cursor));
  return result;
}

// Compare the structured effects rather than translated labels. Two identical
// labels can have different amounts, conditions, targets, scopes or durations.
function quickComparison(options) {
  const remainder = options.map(option => ({ ...option }));
  const common = {};
  for (const field of ["direct", "rules", "rolls", "calls"]) {
    const groups = options.map(option => option[field].map(item => ({
      item, key: JSON.stringify(item, (key, value) => key === "source" || key === "option" ? undefined : value)
    })));
    common[field] = [];
    for (const { item, key } of [...groups[0]]) {
      const positions = groups.map(list => list.findIndex(x => x.key === key));
      if (positions.includes(-1)) continue;
      common[field].push(item);
      groups.forEach((list, i) => list.splice(positions[i], 1));
    }
    groups.forEach((list, i) => { remainder[i][field] = list.map(x => x.item); });
  }
  return { common, remainder };
}

function compactRewards(facts) {
  const labels = new Set(), monthly = new Map();
  for (const f of facts) {
    if (activityKinds.has(f.kind) || f.command === "reset_planet") continue;
    const label = factText(f);
    if (!label) continue;
    const name = f.kind === "monthly-resource" && named(f.value);
    if (!name || !label.startsWith(name)) labels.add(label);
    else {
      // Group only identical multipliers AND limits. Preserve every amount.
      const calculation = label.slice(name.length);
      if (!monthly.has(calculation)) monthly.set(calculation, new Set());
      monthly.get(calculation).add(name);
    }
  }
  for (const [calculation, names] of monthly)
    labels.add(new Intl.ListFormat(language).format([...names]) + calculation);
  return [...labels].join(" · ");
}

// A quote is a clue from narrative text, never a predicted damage amount.
// Only surface a single unambiguous text variant, and keep its source visible.
const quickRiskWords = [
  /攻击一切|攻击所有|主要威胁|敌对舰队|attacks? (?:any|every)thing|major threat|hostile fleet/iu,
  /(?:séria|grande) ameaça|frota hostil|(?:große|existenzielle) bedrohung|feindliche flotte/iu,
  /menace majeure|flotte hostile|(?:gran|grave) amenaza|flota hostil/iu,
  /(?:poważne|duże) zagrożenie|wroga flota|серь[её]зн\p{L}* угроз|враждебн\p{L}* флот/iu,
  /重大な脅威|敵対艦隊|(?:심각한|주요) 위협|적대 함대/iu
];
function quickRiskQuote(id) {
  const keys = rows[indices.get(id)]?.descriptions;
  if (keys?.length !== 1) return "";
  const description = named(keys[0], "", id);
  return description.split(/\n+|(?<=[.!?。！？])\s+/u).find(line => quickRiskWords.some(re => re.test(line)))?.trim() || "";
}

// Only follow a single continuation. Keep other choices, rolls and loops visible.
function previewEdge(edge, start, fromChoice = 0) {
  const li = el("li"),
    timing = compactTiming({ ...edge, path: [], phase: "option" });
  const terms = edgeTerms({ ...edge, delay: null });
  if (terms) li.append(el("small", terms, "term"));
  if (timing) li.append(el("span", timing, "probability"));
  if (!edge.target || edge.state) {
    li.append(el("span", ui(edge.state === "none" ? "noFollow" : "uncertain")));
    return li;
  }
  const seen = new Set([start]),
    rewards = [],
    projects = [];
  let id = edge.target,
    note = "",
    gated = false,
    scope = "",
    completed = false;
  for (let depth = 0; depth < 6; depth++) {
    if (seen.has(id)) {
      note = ui("loop");
      break;
    }
    seen.add(id);
    const node = guideNode(id);
    if (!node) {
      note = ui("uncertain");
      break;
    }
    const count = node.choiceCount ?? node.choices?.length ?? 0;
    const local = factsFor(id).filter(f => f.phase === "immediate" || count === 1 && f.option === 1);
    if (node.kind === "project") projects.push(id);
    if ((node.kind === "event" && node.condition) || node.gatedChoice || (count === 1 && node.choices?.[0].length))
      gated = true;
    for (const conditional of [false, true]) {
      const reward = compactRewards(local.filter(f => Boolean(gated || f.conditional) === conditional));
      if (reward) rewards.push([conditional ? ui("conditional") : "", completed ? ui("onCompletion") : "", scope,
        reward].filter(Boolean).join(" · "));
    }
    if (count > 1 || node.edges.length > 1) {
      note = count > 1 ? ui("choosePath") : ui("quick.parallel");
      break;
    }
    const next = node.edges[0];
    if (!next) break;
    if (depth === 5) {
      note = ui("previewMore");
      break;
    }
    if (next.state || !next.target) {
      note = ui(next.state === "none" ? "noFollow" : "uncertain");
      break;
    }
    if (next.path?.some(x => x.weight != null || x.chance != null || x.condition && (x.kind !== "scope" ||
        /=|^(?:random|every|ordered)_/.test(x.condition))) || next.delay) {
      note = compactTiming(next);
      break;
    }
    if (node.kind === "project" && next.phase === "on_success") completed = true;
    else if (!["option", "immediate", "after"].includes(next.phase)) {
      note = ui("phase." + next.phase, ui("conditional"));
      break;
    }
    scope = edgeTerms(next);
    id = next.target;
  }
  const first = projects[0] || edge.target;
  li.append(nodeControl((projects.length ? ui("kind.project") + " · " : "") + guideNodeTitle(first), first, 0, fromChoice));
  const quote = quickRiskQuote(edge.target);
  if (quote) {
    const evidence = el("blockquote", undefined, "quick-risk");
    evidence.append(el("strong", ui("quick.risk")), el("span", quote));
    li.append(evidence);
  }
  for (const key of projects) {
    const brief = projectBrief(guideNode(key));
    if (brief) li.append(el("p", brief, "next-step"));
  }
  for (const line of rewards) li.append(el("p", line, "next-step"));
  if (note) li.append(el("span", note, "term"));
  return li;
}

function quickBranchLabel(branch) {
  if (branch.chance != null) return formatNumber(branch.chance) + "%";
  if (branch.weight != null) return ui("weight") + " " + (numeric(branch.weight) ?
    formatNumber(branch.weight) : ui("perSave"));
  return ui("perSave");
}

function quickRoll(parent, roll, id, choice) {
  const section = el("div", undefined, "quick-roll");
  const context = roll.context.flatMap(step => [
    step.kind === "scope" ? scopeText(step.value) : "",
    step.condition ? conditionText(step.condition) : "",
    step.kind === "switch" ? ui("conditional") : ""
  ]).filter(Boolean);
  // Empty slots schedule nothing. The heading can describe the common delay
  // only if every actual outcome is a call with that delay.
  const delay = roll.branches.find(b => b.calls.length)?.calls[0].delay;
  const sameDelay = delay && roll.branches.every(branch => !branch.direct.length && !branch.rolls.length &&
    branch.calls.every(call => call.delay === delay));
  if (sameDelay) context.push(ui("afterTime").replace("{time}", conditionText(delay)));
  section.append(el("strong", [ui("quick.random"), ...context].join(" · "), "quick-label"));
  const list = el("ul", undefined, "quick-branches");
  for (const branch of roll.branches) {
    const item = el("li"), result = el("div");
    item.append(el("span", quickBranchLabel(branch), "quick-odds"), result);
    if (branch.condition) result.append(el("small", conditionText(branch.condition), "term"));
    if (!branch.direct.length && !branch.calls.length && !branch.rolls.length)
      result.append(el("span", ui("quick.empty"), "quiet"));
    else {
      facts(result, branch.direct);
      const calls = sameDelay ? branch.calls.map(call => ({ ...call, delay: null })) : branch.calls;
      quickFollowUps(result, id, choice, branch.rolls, calls);
    }
    list.append(item);
  }
  section.append(list);
  parent.append(section);
}

function quickFollowUps(parent, id, choice, rolls, calls) {
  for (const roll of rolls) quickRoll(parent, roll, id, choice);
  if (!calls.length) return;
  if (rolls.length) parent.append(el("strong", ui("quick.separate"), "quick-label"));
  const list = el("ul", undefined, "previews");
  for (const edge of calls) list.append(previewEdge(edge, id, choice));
  parent.append(list);
}

function followPreview(parent, id, result) {
  const { number, replies, rolls, calls } = result;
  if (spoilers && replies.length) {
    const reply = el("div", undefined, "speech");
    reply.append(el("span", ui("reply"), "speaker"));
    textVariants(reply, replies);
    parent.append(reply);
  }
  if (spoilers) quickFollowUps(parent, id, number, rolls, calls);
  else if (replies.length || calls.length || rolls.length) parent.append(el("span", ui("masked"), "quiet"));
  if (spoilers && result.hasRoute)
    parent.append(link(ui("previewMore"), nextNodeUrl(readRoute(), id, number, number, "follow"), "quiet-link"));
}

function phaseSummary(parent, entry, phaseKey, label) {
  const effects = entry[phaseKey];
  if (!effects?.length) return;
  const edges = guideNode(entry.id).edges.filter(edge => !edge.option && edge.phase === phaseKey);
  const { direct, rolls, calls } = quickOutcomes(effects, edges);
  const body = el("div");
  facts(body, direct);
  if (spoilers) quickFollowUps(body, entry.id, 0, rolls, calls);
  if (body.hasChildNodes()) {
    const section = el("section", undefined, "common");
    section.append(el("h3", ui(label)), body);
    parent.append(section);
  }
}

function quickCard(id, result, focus, shared) {
  const { number, names, direct, rules, rolls, calls, replies } = result;
  const article = el("article", undefined, "quick-card" + (focus === number ? " focused" : ""));
  article.id = "choice-" + number;
  const caption = el("header"), title = el("h4");
  title.append(el("span", number, "quick-index"), el("span", buttonTitle(id, number)));
  caption.append(title);
  if (names.some(n => n.condition) || names.length > 1)
    caption.append(lazyDisclosure(ui("variants"), container => textVariants(container, names, true)));
  article.append(caption);

  const now = el("div", undefined, "quick-now");
  facts(now, direct);
  guideRules(now, rules);
  if (!now.hasChildNodes() && !replies.length && !calls.length && !rolls.length)
    now.append(el("span", ui(shared ? "quick.same" : "noDirect"), "quiet"));
  if (now.hasChildNodes()) article.append(now);

  const later = el("div", undefined, "quick-later");
  followPreview(later, id, result);
  if (later.hasChildNodes()) article.append(later);
  return article;
}

function quickCards(parent, id, options, focus) {
  const compare = options.length === 2 || options.length === 3;
  const { common, remainder } = compare ? quickComparison(options) : { remainder: options };
  const grid = el("div", undefined, "quick-grid" + (compare ? " cols-" + options.length : " quick-rows"));
  parent.replaceChildren();
  let shared = false;
  if (common) {
    const body = el("div");
    facts(body, common.direct);
    guideRules(body, common.rules);
    if (spoilers) quickFollowUps(body, id, 0, common.rolls, common.calls);
    else if (common.rolls.length || common.calls.length) body.append(el("span", ui("masked"), "quiet"));
    if (body.hasChildNodes()) {
      const group = el("section", undefined, "quick-common");
      group.append(el("h4", ui("quick.common")), body);
      parent.append(group);
      shared = true;
    }
  }
  for (const result of remainder) grid.append(quickCard(id, result, focus, shared));
  parent.append(grid);
}

function quickPicker(parent, options, id, render, focus) {
  const picker = el("fieldset", undefined, "quick-picker");
  picker.append(el("legend", ui("quick.select")));
  const labels = el("div"), checks = [];
  const previous = history.state?.comparison?.id === id ? history.state.comparison : rooms.quick.comparison;
  const selected = previous?.id === id && (!focus || previous.choices.includes(focus)) ? previous.choices : [];

  function update(save = true) {
    const active = options.filter((_, i) => checks[i].checked);
    for (const check of checks) check.disabled = !check.checked && active.length === 3;
    clear.hidden = active.length < 2;
    if (save) {
      const comparison = { id, choices: active.map(option => option.number) };
      rooms.quick.comparison = comparison;
      history.replaceState({ ...history.state, eventRooms: rooms, comparison }, "");
    }
    render(active.length >= 2 ? active : options);
  }

  for (const option of options) {
    const input = el("input"), label = el("label");
    input.type = "checkbox";
    input.checked = selected.includes(option.number);
    input.addEventListener("change", () => update());
    checks.push(input);
    label.append(input, el("span", option.number + " · " + buttonTitle(id, option.number)));
    labels.append(label);
  }
  const clear = clickButton(ui("quick.clear"), () => {
    for (const check of checks) check.checked = false;
    checks[0].focus();
    update();
  });
  picker.append(labels, clear);
  parent.append(picker);
  update(false);
}

function drawQuick(entry, choice) {
  headings(detail, entry.id, entry, true);
  const edges = guideNode(entry.id).edges;
  if (entry.options.length) {
    const options = entry.options.map((option, i) => {
      const number = i + 1;
      const outgoing = edges.filter(edge => edge.option === number);
      const hasRoute = outgoing.some(edge => edge.state !== "none");
      return { ...option, number, hasRoute, ...quickOutcomes(option.effects, outgoing) };
    });
    const group = section(detail, ui(options.length === 1 ? "quick.single" : "compare"), "quick-choices");
    const body = el("div");
    const render = selected => quickCards(body, entry.id, selected, choice);
    if (options.length > 3) quickPicker(group, options, entry.id, render, choice);
    else render(options);
    group.append(body);
  } else detail.append(el("p", ui("noChoices"), "quiet"));
  phaseSummary(detail, entry, "immediate", "sharedBefore");
  phaseSummary(detail, entry, "after", "sharedAfter");
  if (entry.abort.length) detail.append(lazyDisclosure(ui("phase.abort"), body => phaseSummary(body, entry, "abort",
    "phase.abort")));
  if (spoilers && edges.some(edge => !edge.option))
    detail.append(link(ui("previewMore"), nextNodeUrl(readRoute(), entry.id, 0, choice, "follow"), "action-link"));
  appendix(detail, entry);
}

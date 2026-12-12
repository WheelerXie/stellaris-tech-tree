"use strict";

const pageSize = 30;
const preferenceKey = "stellaris-tech-tree-language";
const data = new Map();
const pending = new Map();
const byId = (id) => document.getElementById(id);
const query = byId("query");
const visibility = byId("visibility");
const languageSelect = byId("language");
const resultList = byId("results");
const detail = byId("detail");
let manifest, rows, indices, pack, language, numberFormat, graph;
let languageRequest = 0;
let routeRequest = 0;
let renderCount = pageSize;
let matches = [];
let normalizedKeys = new Map();

globalThis.stellarisEventData = (key, value) => {
  if (pending.has(key)) data.set(key, value);
};

function load(key) {
  if (data.has(key)) return Promise.resolve(data.get(key));
  if (pending.has(key)) return pending.get(key);
  const asset = document.createElement("script");
  asset.src = "./data/" + key + ".js";
  const ready = new Promise((resolve, reject) => {
    asset.onload = () => data.has(key) ? resolve(data.get(key)) : reject(new Error(key));
    asset.onerror = () => reject(new Error(key));
  }).finally(() => {
    pending.delete(key);
    asset.remove();
  });
  pending.set(key, ready);
  document.head.append(asset);
  return ready;
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function ui(key, fallback = key) {
  return manifest?.ui[language]?.[key] ?? manifest?.ui.en[key] ?? fallback;
}

function text(key) {
  if (key === "BLANK_STRING") return "";
  return pack && Object.hasOwn(pack.text, key) ? pack.text[key] : key;
}

function word(key) {
  return text(key ?? "").replace(/£([\w.-]+)(?:\|[^£]*)?£/g, (_, name) => {
    if (name === "building") return ""; // Icon before a localized building name.
    if (Object.hasOwn(pack.text, name)) return text(name);
    return Object.hasOwn(pack.text, name + "_research") ? text(name + "_research") : name;
  });
}

function source(origin) {
  return origin.file + ":" + origin.line;
}

function code(value) {
  return el("code", value, "script");
}

function disclosure(label, content, open = false) {
  const details = el("details");
  const summary = el("summary", label);
  details.append(summary, content);
  details.open = open;
  return details;
}

function section(parent, heading, className = "panel", level = "h3") {
  const node = el("section", undefined, className);
  node.append(el(level, heading));
  parent.append(node);
  return node;
}

function link(label, url, className) {
  const anchor = el("a", label, className);
  anchor.href = url;
  return anchor;
}

function formatNumber(value) {
  return String(value).trim() && Number.isFinite(Number(value)) ? numberFormat.format(Number(value)) : value;
}

function title(id) {
  const index = indices.get(id);
  if (index === undefined) return id;
  return rows[index].titles.map(word).find(Boolean) ?? id;
}

function choiceTitle(id, number) {
  const slot = rows[indices.get(id)]?.names[number - 1] ?? [];
  return slot.map(word).find(Boolean) ?? ui("choice") + " " + number;
}

function normalized(value) {
  return value.normalize("NFKC").toLowerCase().replace(/\[[^\]]*]/g, " ")
    .replace(/[‘’“”]/g, "").replace(/\s+/g, " ").trim();
}

function dynamicParts(value) {
  const names = new Set();
  for (const match of value.matchAll(/\[(?:[^[\]]*\.)?([\w]+)(?:\([^[\]]*\))?]/g)) names.add(match[1]);
  return [...names];
}

function preferredLanguage() {
  const codes = new Map(manifest.locales.map(({ code }) => [code.toLowerCase(), code]));
  const linked = new URL(location.href).searchParams.get("lang");
  let saved;
  try { saved = localStorage.getItem(preferenceKey); } catch { /* Storage is optional in file viewers. */ }
  for (const candidate of [linked, saved, ...(navigator.languages || [navigator.language])]) {
    const tag = candidate?.toLowerCase();
    if (!tag) continue;
    if (codes.has(tag)) return codes.get(tag);
    const base = tag.split("-")[0];
    if (base === "zh") return "zh-Hans";
    if (base === "pt") return "pt-BR";
    if (codes.has(base)) return codes.get(base);
  }
  return "en";
}

async function setLanguage(code, save) {
  const request = ++languageRequest;
  let nextPack;
  try {
    nextPack = await load("locale/" + code);
  } catch (error) {
    if (request !== languageRequest) return;
    if (!pack) throw error;
    languageSelect.value = language;
    byId("result-status").textContent = ui("loadFailed");
    return;
  }
  if (request !== languageRequest) return;
  language = code;
  pack = nextPack;
  normalizedKeys = new Map();
  numberFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 3 });
  languageSelect.value = language;
  if (save) {
    try { localStorage.setItem(preferenceKey, language); } catch { /* The current selection still works. */ }
    const url = new URL(location.href);
    url.searchParams.set("lang", language);
    history.replaceState(history.state, "", url);
  }
  document.documentElement.lang = language;
  document.title = ui("title");
  byId("lookup-title").textContent = ui("title");
  byId("query-label").textContent = ui("search");
  query.placeholder = ui("search");
  byId("visibility-label").textContent = ui("visibility");
  byId("language-label").textContent = ui("language");
  byId("more-results").textContent = ui("more");
  byId("tech-link").textContent = ui("tech");
  byId("tech-link").href = "../index.html?lang=" + encodeURIComponent(language);
  byId("event-link").textContent = ui("title");
  const filterValue = visibility.value || "player";
  visibility.replaceChildren(...["player", "all", "backstage"].map((key) => new Option(ui(key), key)));
  visibility.value = filterValue;
  localizeControls();
  await showRoute();
}

function renderText(parent, value, showDynamic = true) {
  const line = el("p", undefined, "text-block");
  const pieces = value.split(/(\[[^\[\]]+])/);
  for (const part of pieces) {
    line.append(part.startsWith("[") ? el("span", part, "placeholder") : document.createTextNode(part));
  }
  parent.append(line);
  if (!showDynamic) return;
  for (const name of dynamicParts(value)) {
    if (!Object.hasOwn(pack.scriptedText, name)) continue;
    const variants = el("div");
    renderVariants(variants, pack.scriptedText[name], false);
    parent.append(disclosure(ui("dynamicText") + " · " + name, variants));
  }
}

function renderVariants(parent, variants, showDynamic = true) {
  parent.classList.add("variants");
  for (const variant of variants) {
    if (!word(variant.key) && !variant.condition) continue;
    const item = el("div", undefined, "variant");
    renderText(item, word(variant.key), showDynamic);
    if (variant.condition) item.append(code(variant.condition));
    parent.append(item);
  }
}

function renderRules(parent, rules) {
  const list = el("ul", undefined, "rules");
  for (const rule of rules) {
    const item = el("li");
    item.append(el("div", ui("rule." + rule.kind, rule.kind), "rule-label"), code(rule.script));
    if (rule.hints) renderVariants(item, rule.hints);
    list.append(item);
  }
  parent.append(list);
}

function renderPath(parent, edge) {
  for (const step of edge.path ?? []) {
    if (step.chance !== undefined) parent.append(el("div", formatNumber(step.chance) + "%", "val"));
    else if (step.weight !== undefined) parent.append(el("div", ui("weight") + " " + formatNumber(step.weight), "quiet"));
    if (step.kind === "hidden") parent.append(el("div", ui("kind.hidden"), "quiet"));
    if (step.kind === "next_rift_stage") parent.append(el("div", ui("phase.next_rift_stage"), "rule-label"));
    if (step.condition) parent.append(code(step.condition));
  }
  if (edge.delay) parent.append(el("div", ui("delay"), "rule-label"), code(edge.delay));
}

function nodeTitle(key) {
  const node = graph?.[key];
  if (indices.has(key)) return title(key);
  if (!node) return key;
  const label = ui("source." + node.name, word(node.nameKey) || node.name);
  return node.kind === "archaeology-stage" ? label + " · " + ui("kind.archaeology-stage") + " " + node.name.split("/").pop() : label;
}

const wrapperKinds = new Set(["scope", "hidden", "scripted", "branch", "random", "switch"]);
const activityKinds = new Set(["project", "anomaly", "archaeology", "situation", "rift", "contact", "action"]);

function containsMode(effect, tips) {
  if (effect.kind === "tooltip") return tips;
  if (!tips && !wrapperKinds.has(effect.kind)) return true;
  return (effect.children ?? []).some((child) => containsMode(child, tips));
}

function effectList(entries, tips = false) {
  const list = el("ul", undefined, "effects");
  for (const effect of entries) {
    if (!containsMode(effect, tips)) continue;
    const item = el("li");
    showEffect(item, effect, tips);
    list.append(item);
  }
  return list;
}

function showEffect(item, effect, tips) {
  const { kind, value, amount, command, script, condition, children, target, delay, chance, weight } = effect;
  if (kind === "tooltip") {
    if (effect.text?.length) renderVariants(item, effect.text);
    if (script) item.append(disclosure(ui("script"), code(script)));
    return;
  }
  let label = ui("command." + command, ui("kind." + kind, command ?? kind));
  if (kind === "branch") {
    if (chance !== undefined) label = formatNumber(chance) + "%";
    else if (weight !== undefined) label = ui("weight") + " " + formatNumber(weight);
    else label = ui("kind.branch");
  }
  if (kind === "resource" || kind === "monthly-resource") {
    const cost = kind === "resource" && Number(amount) < 0;
    const figure = (Number(amount) > 0 && kind === "resource" ? "+" : "") + (formatNumber(amount) ?? "…");
    label = ui(cost ? "cost" : kind === "resource" ? "resource" : "monthlyResource");
    item.append(el("strong", label + " · " + word(value) + (kind === "monthly-resource" ? " × " : " ") + figure,
      cost ? "cost" : "val"));
    if (script) item.append(code(script));
  } else if (kind === "event") {
    item.append(el("span", label + " · "));
    item.append(indices.has(target) ? nodeControl(title(target), target) : el("span", target ?? value, "uncertain"));
    if (indices.has(target)) item.append(el("span", " · " + target, "quiet"));
  } else if (activityKinds.has(kind)) {
    item.append(el("strong", label + " · " + (word(value) || target), "val"));
    if (script) item.append(disclosure(ui("script"), code(script)));
  } else if (wrapperKinds.has(kind)) {
    const grouped = el("div");
    if (condition) grouped.append(code(condition));
    if (children) grouped.append(effectList(children, tips));
    let caption = label;
    if (kind === "scope" || kind === "switch") caption += value ? " · " + value : "";
    if (kind === "scripted") caption += command ? " · " + command : "";
    item.append(disclosure(caption, grouped, true));
    return;
  } else if (kind === "no-event") {
    item.append(el("span", (chance === undefined ? "" : formatNumber(chance) + "% · ") + ui("noFollow")));
  } else if (kind === "script" || kind === "unresolved") {
    const container = el("div");
    if (script) container.append(code(script));
    container.append(el("div", source(effect.source), "quiet source"));
    item.append(disclosure(label + (command ? " · " + command : ""), container));
  } else {
    let suffix = value ? " · " + word(value) : "";
    if (amount !== undefined) suffix += " · " + formatNumber(amount);
    if (kind === "modifier" && /\b(?:days|months|years)\s*=\s*-1\b/i.test(script ?? "")) suffix += " · " + ui("permanent");
    const className = kind === "state" ? "quiet" : "val";
    item.append(el(kind === "state" ? "span" : "strong", label + suffix, className));
    if (script) item.append(disclosure(ui("script"), code(script)));
  }
  if (delay) item.append(el("span", ui("delay"), "quiet"), code(delay));
  if (condition) item.append(code(condition));
  if (children) item.append(effectList(children, tips));
}

function effectsSection(parent, label, entries, className = "panel", level = "h3") {
  if (!entries.length) return;
  const effects = effectList(entries);
  const tips = effectList(entries, true);
  if (effects.children.length) section(parent, label, className, level).append(effects);
  if (tips.children.length) section(parent, ui("tips"), className, level).append(tips);
}

function drawEvidence(container, entry) {
  const route = readRoute();
  container.append(el("p", source(entry.source), "quiet source"));
  if (entry.base) container.append(el("p", ui("inherits") + " · " + entry.base, "quiet"));
  const extraTitles = entry.titles.filter((variant, index) => index > 0 || variant.condition);
  if (extraTitles.length) renderVariants(section(container, ui("titleVariants")), extraTitles);
  if (entry.descriptions.length) renderVariants(section(container, ui("description")), entry.descriptions);
  if (entry.rules.length) renderRules(section(container, ui("triggers")), entry.rules);
  if (entry.incoming.length) {
    const panel = section(container, ui("sources"));
    const list = el("ul", undefined, "rules");
    for (const incoming of entry.incoming) {
      const item = el("li");
      const name = indices.has(incoming.from) ? title(incoming.from)
        : ui("source." + incoming.name, word(incoming.nameKey) || incoming.name);
      item.append(el("span", ui("kind." + incoming.kind, incoming.kind) + " · ", "quiet"));
      item.append(nodeControl(name, incoming.from, incoming.call.option || 0));
      item.append(el("div", phase(incoming.call.phase) + " · " + source(incoming.call.source), "quiet source"));
      if (incoming.condition) item.append(code(incoming.condition));
      renderPath(item, incoming.call);
      list.append(item);
    }
    if (list.children.length > 5) panel.append(disclosure(ui("sources") + " · " + list.children.length, list));
    else panel.append(list);
  }
  effectsSection(container, ui("phase.immediate"), entry.immediate);
  if (entry.options.length) {
    const group = section(container, ui("options"), "");
    const choices = el("div", undefined, "choices");
    entry.options.forEach((option, index) => {
      const number = index + 1;
      const card = el("section", undefined, "panel choice");
      card.append(el("h4", choiceTitle(entry.id, number)));
      if (option.source.file !== entry.source.file) card.append(el("p", source(option.source), "quiet source"));
      const extra = option.names.filter((variant, index) => index > 0 || variant.condition);
      if (extra.length) renderVariants(card, extra);
      if (option.dialogOnly) card.append(el("p", ui("dialogueOption"), "quiet"));
      if (option.rules.length) renderRules(section(card, ui("conditions"), "", "h4"), option.rules);
      if (option.replies.length) renderVariants(section(card, ui("reply"), "", "h4"), option.replies);
      effectsSection(card, ui("effects"), option.effects, "", "h4");
      if (route.mode === "quick" && followEdges(entry.id, number).length)
        card.append(link(ui("choiceChain"), nextNodeUrl(route, entry.id, number, number, "follow"), "action-link"));
      else if (route.mode === "story")
        card.append(nodeControl(ui("readChoice"), entry.id, number));
      else if (route.mode === "reverse")
        card.append(link(ui("fromHere"), eventUrl(entry.id, "reverse", number)));
      choices.append(card);
    });
    group.append(choices);
  }
  effectsSection(container, ui("phase.after"), entry.after);
  effectsSection(container, ui("phase.abort"), entry.abort);
  if (entry.chain) {
    const related = rows.map((row, index) => row.chain === entry.chain ? manifest.ids[index] : null)
      .filter((id) => id && id !== entry.id);
    if (related.length) {
      const list = el("ul", undefined, "rules");
      for (const id of related) {
        const item = el("li");
        item.append(nodeControl(title(id), id), el("span", " · " + id, "quiet"));
        list.append(item);
      }
      section(container, ui("related") + " · " + word(entry.chain)).append(disclosure(ui("related"), list));
    }
  }
}

function phase(key) {
  return ui("phase." + key, key);
}

function stateOf(token, event) {
  if (token === "$start") return { key: event, first: true };
  const separator = token.indexOf("\u001f");
  if (separator < 0) return { key: token };
  return { key: token.slice(0, separator), option: Number(token.slice(separator + 1)), first: false };
}

function chainLinks(token, event, choice) {
  const state = stateOf(token, event);
  const node = graph[state.key];
  if (!node) return [];
  if (state.option) {
    return node.edges.filter((edge) => edge.phase === "after" || edge.option === state.option);
  }
  if (!node.choices?.length) return node.edges;
  const choices = node.choices.flatMap((rules, index) => {
    const number = index + 1;
    if (state.first && choice && choice !== number) return [];
    return [{
      target: state.key + "\u001f" + number, phase: "choose", source: rules[0]?.source ?? node.source,
      path: rules.map((rule) => ({ kind: "condition", condition: rule.script }))
    }];
  });
  return [...node.edges.filter((edge) => !edge.option && edge.phase !== "after"), ...choices];
}

function walk(event, choice) {
  const queue = ["$start"];
  const outgoing = new Map();
  const parent = new Map([["$start", null]]);
  const endings = [];
  const unknown = [];
  for (let offset = 0; offset < queue.length; offset++) {
    const current = queue[offset];
    const links = chainLinks(current, event, choice);
    outgoing.set(current, links);
    if (!links.length) endings.push({ current });
    for (const edge of links) {
      if (edge.state === "none") endings.push({ current, edge });
      else if (edge.state === "unknown" || !edge.target) unknown.push({ current, edge });
      else {
        if (!parent.has(edge.target)) {
          parent.set(edge.target, { current, edge });
          queue.push(edge.target);
        }
      }
    }
  }
  // A second encounter can also be a shared child. Only an edge to the active path closes a loop.
  const active = new Set();
  const complete = new Set();
  const loops = [];
  const stack = [{ token: "$start", index: 0 }];
  active.add("$start");
  while (stack.length) {
    const cursor = stack[stack.length - 1];
    const edges = outgoing.get(cursor.token);
    if (cursor.index >= edges.length) {
      active.delete(cursor.token);
      complete.add(cursor.token);
      stack.pop();
      continue;
    }
    const edge = edges[cursor.index++];
    if (!edge.target || edge.state) continue;
    if (active.has(edge.target)) loops.push({ current: cursor.token, edge });
    else if (!complete.has(edge.target)) {
      active.add(edge.target);
      stack.push({ token: edge.target, index: 0 });
    }
  }
  return { outgoing, parent, endings, unknown, loops };
}

function graphLabel(token, event) {
  const state = stateOf(token, event);
  return state.option ? choiceTitle(state.key, state.option) : nodeTitle(state.key);
}

function graphLink(token, event) {
  const state = stateOf(token, event);
  const label = graphLabel(token, event);
  return nodeControl(label, state.key, state.option || 0);
}

function routePath(model, entry) {
  const path = [];
  let step = model.parent.get(entry.current);
  while (step) {
    path.push(step.edge);
    step = model.parent.get(step.current);
  }
  path.reverse();
  if (entry.edge) path.push(entry.edge);
  return path;
}

function paged(list, entries, itemFor) {
  let offset = 0;
  const more = el("button", ui("more"), "more");
  more.type = "button";
  more.addEventListener("click", append);
  list.after(more);
  append();

  function append() {
    const next = entries.slice(offset, offset + pageSize);
    list.append(...next.map(itemFor));
    offset += next.length;
    more.hidden = offset >= entries.length;
  }
}

function drawChain(container, entry, choice) {
  const model = walk(entry.id, choice);
  if (choice) {
    container.append(el("p", ui("choice") + " · " + choiceTitle(entry.id, choice), "rule-label"));
  }
  container.append(el("p", ui("chainNote"), "quiet"));
  const terminal = section(container, ui("endings") + " · " + numberFormat.format(model.endings.length));
  if (model.endings.length) showEndpoints(terminal, model.endings, ui("noFollow"));
  else terminal.append(el("p", ui("noEndings"), "quiet"));

  if (model.loops.length) {
    showEndpoints(section(container, ui("loops") + " · " + numberFormat.format(model.loops.length)), model.loops, ui("loop"));
  }
  if (model.unknown.length) {
    showEndpoints(section(container, ui("uncertain") + " · " + numberFormat.format(model.unknown.length)), model.unknown,
      ui("uncertain"));
  }

  const panel = section(container, ui("routes"));
  const seen = new Set(["$start"]);
  let nextBranch = 0;
  const firstPlacements = new Map();
  const list = el("ul", undefined, "chain-list");
  panel.append(list);
  branchList(list, "$start", new Set(["$start"]));

  function showEndpoints(panel, entries, label) {
    const list = el("ul", undefined, "chain-list");
    panel.append(list);
    paged(list, entries, (ending) => {
      const item = el("li");
      const state = stateOf(ending.current, entry.id);
      if (state.option) item.append(el("span", title(state.key) + " · "));
      item.append(graphLink(ending.current, entry.id));
      if (ending.edge?.target && label === ui("loop"))
        item.append(el("span", " → "), graphLink(ending.edge.target, entry.id));
      item.append(el("span", " · " + label, "quiet"));
      if (ending.edge?.detail) item.append(code(ending.edge.detail));
      const path = routePath(model, ending);
      if (path.length) {
        const hops = el("ol");
        for (const edge of path) {
          const hop = el("li");
          hop.append(el("span", phase(edge.phase) + " · "));
          if (edge.target && !edge.state) {
            hop.append(graphLink(edge.target, entry.id));
            const target = stateOf(edge.target, entry.id);
            if (!target.option && graph[target.key].condition) hop.append(code(graph[target.key].condition));
          } else {
            hop.append(el("span", edge.state === "none" ? ui("noFollow") : ui("uncertain")));
          }
          renderPath(hop, edge);
          hop.append(el("span", source(edge.source), "quiet source"));
          hops.append(hop);
        }
        const trace = disclosure(ui("arrival"), hops);
        trace.className = "trail";
        item.append(trace);
      }
      return item;
    });
  }

  function branchList(list, current, ancestors) {
    const edges = model.outgoing.get(current) ?? [];
    if (!edges.length) {
      list.append(el("li", ui("noFollow"), "quiet"));
      return;
    }
    paged(list, edges, (edge) => {
      const item = el("li");
      const target = edge.target;
      item.append(el("div", phase(edge.phase), "quiet"));
      if (!target || edge.state) {
        item.append(el("span", edge.state === "none" ? ui("noFollow") : ui("uncertain"), "result-state"));
        if (edge.detail) item.append(code(edge.detail));
      } else if (ancestors.has(target)) {
        item.append(el("span", ui("loop") + " · ", "result-state"), graphLink(target, entry.id));
      } else if (seen.has(target)) {
        item.append(el("span", ui("shared") + " · ", "result-state"), graphLink(target, entry.id));
        const original = firstPlacements.get(target);
        if (original) {
          const jump = el("button", ui("showBranch"), "action-link");
          jump.type = "button";
          jump.addEventListener("click", () => {
            for (let current = original; current; current = current.parentElement?.closest("details")) current.open = true;
            original.scrollIntoView({ block: "center" });
            original.querySelector("summary").focus();
          });
          item.append(el("span", " "), jump);
        }
      } else {
        seen.add(target);
        const body = el("div", undefined, "chain-node");
        body.append(graphLink(target, entry.id));
        const targetState = stateOf(target, entry.id);
        if (!targetState.option && graph[targetState.key]?.condition) body.append(code(graph[targetState.key].condition));
        const next = el("ul", undefined, "chain-list");
        body.append(next);
        const branch = disclosure(graphLabel(target, entry.id), body);
        branch.id = "branch-" + ++nextBranch;
        firstPlacements.set(target, branch);
        branch.addEventListener("toggle", () => {
          if (!branch.open || next.dataset.loaded) return;
          next.dataset.loaded = "yes";
          branchList(next, target, new Set([...ancestors, target]));
        });
        item.append(branch);
      }
      renderPath(item, edge);
      item.append(el("div", source(edge.source), "quiet source"));
      return item;
    });
  }
}

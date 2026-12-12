"use strict";

// These keys and paths belong to the extracted game, independently of the selected language.
let outcomeRows, incomingEdges, quickGuide;
const parsedConditions = new Map();
const comparisonSigns = {
  "=": "=",
  "==": "=",
  "!=": "≠",
  ">=": "≥",
  "<=": "≤",
  ">": ">",
  "<": "<"
};

function prose(value, eventId) {
  return (value || "").replace(/\[([^\[\]]+)]/g, (_, name) => {
    let key = /(?:Name|Adj)(?:\(\))?$/i.test(name) ? "objectName" : "savedValue";
    if (eventId && /^(?:root|this)\.GetName$/i.test(name)) {
      const kind = rows[indices.get(eventId)]?.kind;
      if (kind === "ship_event") key = "shipName";
      if (kind === "planet_event") key = "planetName";
    }
    return "〔" + ui(key) + "〕";
  });
}

function named(key, fallback = "", eventId) {
  if (!key) return fallback;
  if (Object.hasOwn(pack.text, key)) return prose(word(key), eventId);
  return /\s/.test(key) && !/[={}]/.test(key) ? prose(key, eventId) : fallback;
}

function gameTitle(id) {
  const row = rows[indices.get(id)];
  return row?.titles.map(key => named(key, "", id)).find(Boolean) || id;
}

function buttonTitle(id, number) {
  const names = rows[indices.get(id)]?.names[number - 1] || [];
  return names.map(key => named(key, "", id)).find(Boolean) || ui("choice") + " " + number;
}

function unit(value, type = "day") {
  if (!Number.isFinite(Number(value))) return ui("perSave");
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: type,
    unitDisplay: "long"
  }).format(Number(value));
}

function numeric(value) {
  return value != null && String(value).trim() !== "" && Number.isFinite(Number(value));
}

function parseCondition(raw) {
  if (parsedConditions.has(raw)) return parsedConditions.get(raw);
  const tokens = raw.match(/"(?:\\.|[^"\\])*"|!=|>=|<=|==|\?=|[={}<>]|[^\s={}<>!]+/g) || [];
  let index = 0;

  function group(depth) {
    if (depth > 48) throw Error();
    const items = [];
    while (index < tokens.length && tokens[index] !== "}") {
      const key = tokens[index++],
        op = tokens[index++],
        value = tokens[index++];
      if (!Object.hasOwn(comparisonSigns, op) || value == null || value === "}") throw Error();
      if (value === "{") {
        items.push({
          key,
          op,
          children: group(depth + 1)
        });
        if (tokens[index++] !== "}") throw Error();
      } else {
        items.push({
          key,
          op,
          value: value.replace(/^"(.*)"$/, "$1")
        });
      }
    }
    return items;
  }
  let result = null;
  if (tokens.length <= 10000) {
    try {
      const items = group(0);
      if (index === tokens.length) result = items;
    } catch {
      /* Untranslated syntax stays in the source disclosure. */ }
  }
  parsedConditions.set(raw, result);
  return result;
}

function joinConditions(items, connective) {
  const parts = [...new Set(items.filter(Boolean))];
  return parts.length > 1 ? "(" + parts.join(" " + ui(connective) + " ") + ")" : parts[0] || "";
}

function conditionText(raw) {
  if (!raw) return "";
  const tree = parseCondition(raw);
  if (!tree) return ui("depends");
  if (tree.length === 2 && tree.every(item => item.op === "=" && numeric(item.value) && Number(item.value) >= 0)) {
    const base = tree.find(item => item.key === "days");
    const random = tree.find(item => item.key === "random");
    if (base && random) {
      const start = Number(base.value), span = Number(random.value);
      return span ? formatNumber(start) + "–" + unit(start + span) : unit(start);
    }
  }
  const translate = ({
    key,
    op,
    value,
    children
  }) => {
    const name = key.toLowerCase();
    const kids = children || [];
    const field = k => kids.find(x => x.key === k);
    const terms = () => kids.map(translate);
    const comparison = item => comparisonSigns[item.op] + " " + (numeric(item.value) ? formatNumber(item.value) : ui(
      "perSave"));
    const unknown = () => ui("depends");
    if (children) {
      if (["and", "or", "not", "nor", "nand"].includes(name)) {
        const inner = joinConditions(terms(), name === "or" || name === "nor" ? "or" : "and");
        return ["not", "nor", "nand"].includes(name) ? ui("not") + " " + inner : inner;
      }
      if (["allow", "trigger", "exclusive_trigger", "pre_triggers", "limit", "requirements", "potential", "and", "this",
          "root"
        ].includes(name))
        return joinConditions(terms(), "and");
      if (["owner", "from", "fromfrom", "planet", "capital_scope"].includes(name)) {
        return scopeText(name) + " · " + joinConditions(terms(), "and");
      }
      if (name === "resource_stockpile_compare" && field("resource") && field("value") && kids.length === 2)
        return ui("stock") + " · " + named(field("resource").value, ui("resource")) + " " + comparison(field("value"));
      if (name === "has_resource" && field("type") && field("amount") && kids.length === 2)
        return ui("stock") + " · " + named(field("type").value, ui("resource")) + " " + comparison(field("amount"));
      if (name === "check_variable" && field("which")?.value === "owned_cc_var" && field("value") && kids.length === 2)
        return ui("holding") + " " + comparison(field("value"));
      if (name === "custom_tooltip" || name === "custom_tooltip_fail") {
        const conditions = kids.filter(item => !["fail_text", "success_text", "text"].includes(item.key));
        const translated = conditions.length ? joinConditions(conditions.map(translate), "and") : unknown();
        const hint = named(field("fail_text")?.value || field("text")?.value);
        return hint && translated.includes(unknown()) ? hint : translated;
      }
      if (name === "any_situation" && field("is_situation_type")?.value === "situation_nomad_economy" &&
        field("situation_progress") && kids.length === 2)
        return ui("reserves") + " " + comparison(field("situation_progress"));
      if (name === "mean_time_to_happen") return ui("rule.mean_time_to_happen") + " · " + joinConditions(terms(),
      "and");
      return unknown();
    }
    if (["has_technology", "has_ethic", "has_trait", "has_origin", "has_authority", "has_civic", "has_modifier",
        "is_planet_class", "has_dlc"
      ].includes(name))
      return (op === "!=" ? ui("not") + " " : "") + named(value, name === "has_dlc" ? value : unknown());
    if (name === "is_nomadic") return (value === "no" ? ui("not") + " " : "") + ui("nomad");
    if (name === "shipclass_science_ship" && numeric(value)) return ui("scienceShip") + " × " + formatNumber(value);
    if (name === "leader" && value === "scientist") return ui("scientist");
    if (["days_to_research", "timelimit"].includes(name))
      return name === "timelimit" && value === "-1" ? "" : ui(name === "timelimit" ? "timeLimit" : "researchTime") +
        " " + unit(value);
    if (name === "cost") return value === "0" ? "" : ui("cost") + " " + (numeric(value) ? formatNumber(value) : ui("perSave"));
    if (name === "tech_department") return named(value.replace(/_technology$/, "_research"), named(value));
    if (["hours", "days", "months", "years"].includes(name)) return unit(value, name.slice(0, -1));
    if (["is_triggered_only", "fire_only_once"].includes(name) && value === "yes") return ui(name ===
      "is_triggered_only" ? "calledOnly" : "rule.fire_only_once");
    return unknown();
  };
  return joinConditions(tree.map(translate), "and");
}

function scopeText(scope) {
  if (scope === "capital_scope") return ui("scope.capital");
  if (["owner", "planet", "planet_owner", "from", "fromfrom", "fromfromfrom"].includes(scope))
    return ui("scope." + (scope === "planet_owner" ? "owner" : scope.startsWith("from") ? "from" : scope));
  return scope && !["this", "root"].includes(scope) ? ui("kind.scope") + " · " + ui("perSave") : "";
}

function edgeTerms(edge) {
  const labels = [];
  for (const step of edge.path || []) {
    if (step.chance != null) labels.push(ui("chanceStep") + " " + formatNumber(step.chance) + "%");
    else if (step.weight != null) labels.push(ui("weight") + " " + (numeric(step.weight) ? formatNumber(step.weight) : ui(
      "perSave")));
    if (step.kind === "next_rift_stage") labels.push(ui("phase.next_rift_stage"));
    if (step.condition) labels.push(step.kind === "scope" && !step.condition.includes("=") ? scopeText(step.condition) :
      conditionText(step.condition));
  }
  if (edge.delay) labels.push(ui("delay") + " " + conditionText(edge.delay));
  return [...new Set(labels.filter(Boolean))].join(" · ");
}

function factText(fact) {
  const {
    kind,
    command,
    amount,
    value,
    script
  } = fact;
  const n = numeric(amount) ? Number(amount) : null;
  const signed = v => (v > 0 ? "+" : "") + formatNumber(v);
  if (kind === "state" && /^set_timed_\w+_flag$/.test(command) && /(?:^|_)cooldown$/i.test(value)) {
    const duration = /\b(days|months|years)\s*=\s*(\d+)\b/.exec(script || "");
    if (duration) return ui("cooldown") + " · " + unit(duration[2], duration[1].slice(0, -1));
  }
  if (kind === "state" && value === "owned_cc_var" && ["change_variable", "subtract_variable"].includes(command))
    return (n == null ? ui("perSave") : signed(command === "subtract_variable" ? -n : n)) + " " + named(
      "cara_caravancoinz.title", ui("holding"));
  if (kind === "resource") {
    const computed = n === null || /\b(?:factor|min|max)\s*=/.test(script || "");
    return (computed ? ui("perSave") : signed(n)) + " " + named(value, ui("resource"));
  }
  if (kind === "deposit" && value) {
    const yieldText = /£(physics|society|engineering)£\s*\+(\d+)\b/i.exec(text(value));
    if (yieldText) return (command === "add_deposit" ? "" : ui("command." + command, ui("kind.deposit")) + " · ") +
      ui("depositYield").replace("{n}", formatNumber(yieldText[2])).replace("{field}", ui("effectField." + yieldText[
        1]));
  }
  if (kind === "monthly-resource") {
    const limits = [
      ["min", "atLeast"],
      ["max", "atMost"]
    ].flatMap(([key, label]) => {
      const match = new RegExp("\\b" + key + "\\s*=\\s*([\\d.-]+)").exec(script || "");
      return match ? [ui(label) + " " + formatNumber(match[1])] : [];
    });
    return named(value, ui("resource")) + " · " + ui("monthlyResource") + (n == null ? "" : " × " + formatNumber(n)) +
      (limits.length ? " (" + limits.join(" · ") + ")" : "");
  }
  if (kind === "state" || kind === "script" || kind === "unresolved") return "";
  if (kind === "event" || kind === "no-event") return "";
  const label = ui("command." + command, ui("kind." + kind, ""));
  if (!label) return "";
  const local = named(value);
  if (command === "add_modifier" && local && /\b(days|months|years)\s*=\s*-1\b/.test(script || ""))
    return ui("permanentModifier").replace("{name}", local);
  const parts = [label, local];
  if (command === "add_tech_progress" && n != null) parts.push(formatNumber(n * 100) + "%");
  else if (n != null) parts.push(formatNumber(n));
  else if (command === "add_experience" && numeric(value)) parts.push(formatNumber(value));
  if (kind === "modifier") {
    const match = /\b(days|months|years)\s*=\s*(-?\d+)\b/.exec(script || "");
    if (match) parts.push(match[2] === "-1" ? ui("permanent") : unit(match[2], match[1].slice(0, -1)));
  }
  return parts.filter(Boolean).join(" · ");
}

// Keep phase, sign, branch and scope attached to each fact. Hidden wrappers affect visibility in-game, not execution.
function summarizeEffects(effects) {
  const lines = [];
  let unknown = false,
    state = false;

  function visit(items, context) {
    for (const effect of items) {
      if (effect.kind === "tooltip" || effect.chance === 0) continue;
      const next = [...context];
      if (effect.chance != null) next.push(formatNumber(effect.chance) + "%");
      else if (effect.weight != null) next.push(ui("weight") + " " + (numeric(effect.weight) ? formatNumber(effect
        .weight) : ui("perSave")));
      if (effect.condition) next.push(conditionText(effect.condition));
      if (effect.kind === "switch") next.push(ui("conditional"));
      if (effect.kind === "scope") next.push(scopeText(effect.value));
      if (effect.command === "set_saved_date" && items.some(item => item.kind === "state" &&
        item.value && effect.script?.includes(item.value + "_timer") && factText(item))) continue;
      if (["script", "unresolved"].includes(effect.kind)) {
        unknown = true;
        next.push(ui("conditional"));
      }
      const label = wrapperKinds.has(effect.kind) ? "" : factText(effect);
      if (effect.kind === "state" && !label) state = true;
      if (!!label) lines.push({
        label,
        context: [...new Set(next.filter(Boolean))].join(" · "),
        cost: effect.kind === "resource" && numeric(effect.amount) && Number(effect.amount) < 0
      });
      if (effect.children?.length) visit(effect.children, next);
    }
  }
  visit(effects, []);
  return {
    lines,
    unknown,
    state
  };
}

function guideNodeTitle(id) {
  if (indices.has(id)) return gameTitle(id);
  const node = guideNode(id);
  if (!node) return ui("uncertain");
  const name = ui("source." + node.name, named(node.nameKey, ui("kind." + node.kind, ui("kind.source"))));
  return node.kind === "archaeology-stage" ? name + " · " + ui("kind.archaeology-stage") + " " + node.name.split("/")
  .pop() : name;
}

function guideNode(id) {
  return graph?.[id] || quickGuide?.nodes[id];
}

function factsFor(id) {
  return outcomeRows?.[indices.get(id)] || quickGuide?.facts[id] || [];
}

function followEdges(id, choice) {
  const edges = guideNode(id)?.edges || [];
  if (!indices.has(id)) return edges;
  return edges.filter(edge => edge.option === choice || !edge.option && ["after", "immediate"].includes(edge.phase));
}

function makeIncoming() {
  if (incomingEdges) return incomingEdges;
  incomingEdges = new Map();
  for (const [from, node] of Object.entries(graph))
    for (const edge of node.edges) {
      if (!edge.target || edge.state) continue;
      if (!incomingEdges.has(edge.target)) incomingEdges.set(edge.target, []);
      incomingEdges.get(edge.target).push({
        from,
        edge
      });
    }
  return incomingEdges;
}

function reachableResults(event, choice) {
  const model = walk(event, choice),
    results = [],
    used = new Set();
  for (const [token, edges] of model.outgoing) {
    const {
      key,
      option
    } = stateOf(token, event);
    if (!indices.has(key)) continue;
    factsFor(key).forEach((fact, index) => {
      if (fact.option !== (option || 0) || fact.phase === "after" && !option && graph[key]?.choices?.length) return;
      add(index);
    });
    if (option) factsFor(key).forEach((fact, index) => {
      if (fact.phase === "after") add(index);
    });
    if (!edges.length || edges.some(edge => edge.state === "none")) add(-1);

    function add(index) {
      const endingChoice = index < 0 ? option || 0 : factsFor(key)[index].option;
      const identity = key + "/" + index + "/" + endingChoice;
      if (used.has(identity)) return;
      used.add(identity);
      results.push({
        id: key,
        index,
        choice: endingChoice,
        token
      });
    }
  }
  return {
    model,
    results
  };
}

function effectAt(entry, fact) {
  const items = fact.option ? entry.options[fact.option - 1]?.effects : entry[fact.phase];
  let children = items,
    effect, context = [];
  for (const index of fact.path.split(".")) {
    effect = children?.[Number(index)];
    if (!effect) return null;
    context.push(effect);
    children = effect.children;
  }
  return {
    effect,
    context
  };
}

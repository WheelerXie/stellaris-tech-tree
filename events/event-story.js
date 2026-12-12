"use strict";

// One trail entry is one chapter. Older links recorded opening a chapter and
// choosing its reply as two visits. Keep genuine loops and explicit forks.
function storyTrail({id, choice, trail}) {
  const chapters = [];
  for (const [index, step] of trail.entries()) {
    const [key, slot, fork] = step;
    if (!Object.hasOwn(graph, key)) continue;
    const next = trail[index + 1] || [id, choice];
    if (!slot && key === next[0] && next[1] && fork === undefined) continue;
    const number = graph[key].choices?.[slot - 1] ? slot : 0;
    chapters.push(Number.isSafeInteger(fork) && fork >= 0 ? [key, number, fork] : [key, number]);
  }
  return chapters;
}

function storyEdges(id, choice) {
  const node = graph[id];
  if (node.kind !== "event") return node.edges;
  return node.edges.filter(edge => edge.phase === "immediate" || edge.phase === "after" ||
    edge.phase === "option" && edge.option === choice);
}

function storyKnown(edge) {
  return !edge.state && edge.target && Object.hasOwn(graph, edge.target);
}

// Reading a deterministic continuation takes a single click. A random draw,
// conditional call, parallel thread or loop always gets a separate decision.
function storyNext(route, choice) {
  const edges = storyEdges(route.id, choice);
  if (edges.length !== 1 || !storyKnown(edges[0])) return null;
  const [edge] = edges;
  if (edge.target === route.id || route.trail.some(([id]) => id === edge.target)) return null;
  if (edge.path?.some(step => step.weight != null || step.chance != null ||
    !["hidden", "scope"].includes(step.kind) ||
    step.condition && (step.kind !== "scope" || /=|^(?:random|every|ordered)_/.test(step.condition)))) return null;
  return edge;
}

function storyDestination(route, choice, edge) {
  const step = [route.id, choice];
  // Two calls can have the same target but different timing and conditions.
  const edges = storyEdges(route.id, choice);
  if (edges.filter(other => other.target === edge.target).length > 1) step.push(edges.indexOf(edge));
  return storyUrl(edge.target, 0, [...route.trail, step]);
}

function storyCaption(edge, id) {
  const phase = edge.phase === "immediate" ? ui("story.scheduled") :
    edge.phase === "after" ? ui(graph[id].choices?.length ? "story.after" : "sharedAfter") :
      ui("phase." + edge.phase, ui("conditional"));
  return [phase, edgeTerms(edge)].filter(Boolean).join(" · ");
}

function storyEffects(parent, entry, choice, open) {
  const effects = el("div", undefined, "story-effects");
  const selected = entry.options[choice - 1];
  for (const [label, items] of [["sharedBefore", entry.immediate], ["now", selected?.effects],
    ["sharedAfter", selected?.dialogOnly ? null : entry.after]]) {
    if (!items?.length) continue;
    const body = el("div");
    facts(body, items);
    if (body.hasChildNodes()) effects.append(el("h4", ui(label)), body);
  }
  if (effects.hasChildNodes()) parent.append(disclosure(ui("effects"), effects, open && spoilers));
}

function storyReply(parent, entry, choice, showEffects = false) {
  const selected = entry.options[choice - 1];
  if (selected) {
    parent.append(el("p", buttonTitle(entry.id, choice), "story-selected"));
    if (selected.replies.length) {
      const speech = el("blockquote", undefined, "speech");
      speech.append(el("span", ui("reply"), "speaker"));
      const render = body => textVariants(body, selected.replies, false, entry.id);
      if (spoilers) render(speech);
      else speech.append(lazyDisclosure(ui("revealStep"), render));
      parent.append(speech);
    }
  }
  storyEffects(parent, entry, choice, showEffects);
}

function storyBody(parent, id, entry) {
  if (entry) {
    textVariants(parent, entry.descriptions, false, id);
    if (!parent.hasChildNodes()) parent.append(el("span", entry.hidden ? ui("backstage") : ui("arrive"), "quiet"));
    return;
  }
  const node = graph[id];
  parent.append(el("h3", ui("kind." + node.kind, ui("kind.source"))));
  if (node.condition) parent.append(el("p", node.kind === "project" ? projectBrief(node) : conditionText(node.condition)));
}

function storyBackLabel(id, choice) {
  return ui(choice && graph[id].choices?.length > 1 ? "reselect" : "readBack");
}

function storyFork(trail) {
  for (let index = trail.length - 1; index >= 0; index--) {
    const [id, choice] = trail[index];
    const split = storyEdges(id, choice).length > 1;
    if (split || choice && graph[id].choices?.length > 1) {
      // The last chapter already has a link back to its original choices.
      if (index === trail.length - 1 && !(split && choice)) return null;
      return storyUrl(id, split ? choice : 0, trail.slice(0, index));
    }
  }
  return null;
}

function storyHistory(parent, route) {
  if (!route.trail.length) return;
  const log = el("ol", undefined, "story-log");
  route.trail.forEach(([id, choice], index) => {
    const item = el("li");
    const chapter = lazyDisclosure(guideNodeTitle(id), async body => {
      body.append(el("span", ui("loading"), "quiet"));
      try {
        const entry = await loadEntry(id);
        body.replaceChildren();
        storyBody(body, id, entry);
        if (entry) storyReply(body, entry, choice);
      } catch {
        body.replaceChildren(el("span", ui("loadFailed"), "quiet"));
      }
    });
    item.append(chapter, link(storyBackLabel(id, choice),
      storyUrl(id, 0, route.trail.slice(0, index)), "quiet-link"));
    log.append(item);
  });
  const header = el("nav", undefined, "story-tools");
  header.append(disclosure(ui("story.history") + " · " + formatNumber(route.trail.length), log));
  const fork = storyFork(route.trail);
  if (fork) header.append(link("← " + ui("story.fork"), fork, "quiet-link"));
  parent.append(header);
}

async function storyTransition(parent, route) {
  const [id, choice, fork] = route.trail.at(-1);
  const edges = storyEdges(id, choice);
  const edge = edges[fork]?.target === route.id ? edges[fork] : edges.find(item => item.target === route.id);
  // Browsing an incoming reference is navigation, not a story branch.
  if (!edge) return;
  const block = el("aside", undefined, "story-transition");
  const line = el("div", undefined, "story-line");
  line.append(el("span", guideNodeTitle(id), "speaker"));
  line.append(link("← " + storyBackLabel(id, choice), storyUrl(id, 0, route.trail.slice(0, -1)), "quiet-link"));
  block.append(line);
  try {
    const entry = await loadEntry(id);
    if (entry) storyReply(block, entry, choice);
  } catch {
    block.append(el("span", ui("loadFailed"), "quiet"));
  }
  block.append(el("p", storyCaption(edge, id), "story-timing"));
  if (graph[route.id].kind === "event" && graph[route.id].condition)
    block.append(el("small", ui("conditional") + " · " + conditionText(graph[route.id].condition), "term"));
  parent.append(block);
}

function readingLinks(parent, route) {
  const edges = storyEdges(route.id, route.choice);
  if (!edges.length) {
    parent.append(el("p", ui("noFollow"), "quiet"));
    return;
  }
  const box = section(parent, ui(edges.length === 1 ? "story.continue" : "choosePath"), "story-choices");
  const list = el("div", undefined, "story-paths");
  box.append(list);
  listWithMore(list, edges, edge => {
    const caption = el("span", storyCaption(edge, route.id), "probability");
    if (!storyKnown(edge)) {
      const item = el("div", undefined, "story-unresolved");
      item.append(caption, el("span", ui(edge.state === "none" ? "noFollow" : "uncertain")));
      return item;
    }
    const label = spoilers ? guideNodeTitle(edge.target) : ui("revealStep") + " " + (edges.indexOf(edge) + 1);
    const item = link(label, storyDestination(route, route.choice, edge));
    item.prepend(caption);
    if (route.id === edge.target || route.trail.some(([id]) => id === edge.target))
      item.append(el("span", ui("loop"), "term"));
    return item;
  }, 8);
}

function storyChoices(parent, entry, route) {
  const choices = section(parent, ui("story.choose"), "story-choices");
  const common = graph[entry.id].edges.filter(edge => edge.phase === "immediate" || edge.phase === "after");
  if (spoilers && common.length) {
    const shared = el("div", undefined, "story-shared");
    choices.append(shared);
    listWithMore(shared, common, edge => el("p", storyCaption(edge, entry.id) + " · " +
      (storyKnown(edge) ? guideNodeTitle(edge.target) : ui(edge.state === "none" ? "noFollow" : "uncertain")), "term"), 3);
  }
  entry.options.forEach((option, index) => {
    const number = index + 1;
    if (number === route.choice) return;
    const next = option.dialogOnly ? null : storyNext(route, number);
    const url = next ? storyDestination(route, number, next) : storyUrl(entry.id, number, route.trail);
    const action = link(buttonTitle(entry.id, number), url);
    guideRules(action, option.rules);
    if (spoilers && next?.phase === "option") {
      const timing = edgeTerms(next);
      if (timing) action.append(el("span", timing, "probability"));
    }
    choices.append(action);
  });
}

async function drawStory(entry, route) {
  const request = routeRequest;
  route = {...route, trail: storyTrail(route)};
  const reader = el("div", undefined, "story-reader");
  storyHistory(reader, route);
  const current = el("div", undefined, "story-current");
  if (route.trail.length) {
    await storyTransition(current, route);
    if (request !== routeRequest) return;
    if (!route.choice) current.dataset.storyCurrent = "";
  }
  reader.append(current);
  headings(current, route.id);
  const paper = el("section", undefined, "story-paper");
  storyBody(paper, route.id, entry);
  current.append(paper);
  if (entry?.options.length && !route.choice) storyChoices(current, entry, route);
  else {
    const selected = entry?.options[route.choice - 1];
    if (selected) {
      const answer = el("div", undefined, "story-answer");
      answer.dataset.storyCurrent = "";
      storyReply(answer, entry, route.choice, true);
      guideRules(answer, selected.rules);
      answer.append(link(ui("reselect"), storyUrl(route.id, 0, route.trail), "quiet-link"));
      paper.append(answer);
    } else if (entry) storyReply(paper, entry, 0);
    // A dialogue response can leave the conversation open for another question.
    const dialogue = selected?.dialogOnly && entry.options.length > 1;
    if (dialogue) storyChoices(current, entry, route);
    if (!dialogue || storyEdges(route.id, route.choice).length) {
      readingLinks(current, route);
    }
  }
  if (entry) appendix(reader, entry);
  else reader.append(disclosure(ui("evidence"), el("p", source(graph[route.id].source), "source")));
  detail.append(reader);
}

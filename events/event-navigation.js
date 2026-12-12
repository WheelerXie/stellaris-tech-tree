"use strict";

const modes = ["home", "quick", "story", "reverse"];
const shelfNames = {home: "browse", quick: "quickShelf", story: "shelf", reverse: "outcomeShelf"};
const topics = ["allTopics", "collections", "dialogue", "anomaly", "project", "archaeology", "contact", "rift", "situation"];
const rooms = Object.fromEntries(modes.map(mode => [mode, history.state?.eventRooms?.[mode] || {}]));
let currentPage;
let requestedMode;

function eventUrl(id = "", view = "", choice = 0, extra = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(extra))
    if (value != null && value !== "") params.set(key, String(value));
  return "#" + encodeURIComponent(id) + (view ? "/" + view : "") + (choice ? "/" + choice : "") +
    (params.size ? "?" + params : "");
}

function readRoute(hash = location.hash) {
  const raw = hash.slice(1);
  const cut = raw.indexOf("?");
  const [encoded, view, slot] = (cut < 0 ? raw : raw.slice(0, cut)).split("/");
  const params = new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1));
  let id;
  try { id = decodeURIComponent(encoded); } catch { id = encoded; }
  const mode = view === "story" ? "story" : ["reverse", "chain"].includes(view) ? "reverse" :
    id || view === "quick" ? "quick" : "home";
  const goal = params.get("goal");
  let trail = [];
  try {
    const via = JSON.parse(params.get("via"));
    if (Array.isArray(via)) trail = via.filter(item => Array.isArray(item) && typeof item[0] === "string" &&
      Number.isSafeInteger(item[1]) && item[1] >= 0).slice(-40);
  } catch { /* An incomplete trail can still open its destination. */ }
  return {
    id, mode, view, trail, choice: /^[1-9]\d*$/.test(slot) ? Number(slot) : 0,
    goal: goal !== null && /^(-1|\d+)$/.test(goal) ? Number(goal) : null,
    origin: params.get("from") || "", first: Number(params.get("first")) || 0, at: params.get("at"),
    q: id ? "" : params.get("q") || "",
    collection: params.get("topic") === "collections" ? params.get("collection") || "" : "",
    topic: topics.includes(params.get("topic")) ? params.get("topic") : "allTopics",
    visibility: ["all", "backstage"].includes(params.get("scope")) ? params.get("scope") : "player",
    page: Math.max(1, Math.min(10000, parseInt(params.get("page"), 10) || 1))
  };
}

function libraryUrl(mode, {q, topic, collection, visibility, page} = {}) {
  return eventUrl("", mode === "home" ? "browse" : mode, 0, {
    q, topic: topic && topic !== "allTopics" ? topic : null,
    collection: topic === "collections" ? collection : null,
    scope: visibility && visibility !== "player" ? visibility : null, page: page > 1 ? page : null
  });
}

function nodeUrl(mode, id, choice = 0, trail = [], view = "") {
  if (mode === "reverse") return eventUrl(id, "reverse", choice);
  const via = trail.length ? JSON.stringify(trail.slice(-40)) : null;
  return eventUrl(id, mode === "story" ? "story" : view || (choice ? "option" : ""), choice, {via});
}

function storyUrl(id, choice, trail = []) {
  return nodeUrl("story", id, choice, trail);
}

function nextNodeUrl(route, id, choice = 0, fromChoice = route.choice, view = "") {
  const previous = [route.id, fromChoice];
  if (route.view === "follow") previous.push("follow");
  return nodeUrl(route.mode, id, choice, [...route.trail, previous], view);
}

function goalUrl(goal, origin = "", first = 0) {
  return eventUrl(goal.id, "reverse", goal.choice, {
    goal: goal.index, from: origin, first: first || null, at: origin ? goal.token : null
  });
}

function modeUrl(mode) {
  if (mode === "home") return rooms.home.catalogue || libraryUrl("home");
  return rooms[mode].last || libraryUrl(mode);
}

// History entries keep their own return address, including the query that opened an event.
// Each mode also remembers its most recent screen when the visitor uses the top navigation.
function enterRoute(route) {
  const hash = location.hash || libraryUrl("home");
  const room = rooms[route.mode];
  if (currentPage?.hash !== hash) {
    let returnList;
    if (route.id) {
      if (history.state?.guideHash === hash) returnList = history.state.guideReturn;
      if (requestedMode === route.mode) returnList ||= room.returnList;
      const previous = currentPage?.route;
      if (!returnList && previous && (previous.mode === route.mode || previous.mode === "home" && route.mode === "quick"))
        returnList = previous.id ? currentPage.returnList : currentPage.hash;
      returnList ||= room.returnList || room.directory || libraryUrl(route.mode);
    }
    currentPage = {hash, route, returnList};
  }
  requestedMode = null;
  room.last = hash;
  if (route.id) room.returnList = currentPage.returnList;
  else {
    room.directory = hash;
    room.returnList = hash;
    if (!route.q) room.catalogue = hash;
  }
  history.replaceState({...history.state, eventRooms: rooms, guideHash: hash, guideReturn: currentPage.returnList}, "");
}

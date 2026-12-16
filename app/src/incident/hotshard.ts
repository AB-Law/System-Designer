// "The on-sale that broke one shard": every seat hold for one huge event lands on the same machine.
import { SURVIVES_ZONE } from "../sim/sizing";
import type { Design, Problem } from "../types";
import { link, money, node, reached, sized, userNode } from "./kit";
import { mistake, note, set } from "./machine";
import type { Facts, Finding, Incident, State } from "./types";

export const BY_EVENT = "Event";
export const BY_SEAT = "Seat";

const PROBLEM: Problem = {
  id: "incident_hotshard",
  title: "Incident: one shard on fire",
  difficulty: "hard",
  brief:
    "Stagepass splits its data by event. When one huge tour goes on sale, one shard gets all of it. Change the design so the next on-sale survives, then replay it.",
  constraints: [
    "About 3,000 requests a second, a third of them writes",
    "A seat must never be sold twice",
    "Keep infrastructure under $12,000 a month",
  ],
  traffic: { users: 60000, reqPerUser: 0.05, writeShare: 0.3 },
  latencyTargetMs: 400,
  budget: 12000,
  scenarios: [
    {
      id: "normal",
      title: "Regular day",
      description: "Sales spread across many events.",
      trafficMultiplier: 1,
      interviewQuestion: "Which shard takes the writes when one event is all anyone wants?",
    },
  ],
  requirements: [
    { id: "r-normal", text: "A regular day is served in time", check: { type: "scenarioPass", scenario: "normal" } },
    { id: "r-budget", text: "Monthly cost stays within $12,000", check: { type: "budget" } },
  ],
  rubric: ["The writes of one popular event are spread out, or buyers are let in no faster than one shard can take them."],
};

function startingDesign(): Design {
  const zone = { survives: SURVIVES_ZONE };
  return sized(
    {
      nodes: [
        userNode(PROBLEM),
        node("lb", "load_balancer", zone),
        node("server", "server", { ...zone, size: "M" }),
        node("db", "database", { ...zone, size: "M", splitBy: BY_EVENT }),
      ],
      edges: [link("user", "lb"), link("lb", "server"), link("server", "db")],
    },
    PROBLEM,
  );
}

export interface ShardFacts extends Facts {
  /** writes for one event are spread over every shard */
  spread: boolean;
  /** buyers are queued before they reach the servers */
  waitingRoom: boolean;
  cached: boolean;
}

export interface ShardState {
  relieved: boolean;
}

function facts(design: Design): ShardFacts {
  const live = reached(design);
  const dbs = live.filter((n) => n.blockId === "database");
  return {
    ...money(design, PROBLEM),
    spread: dbs.length > 0 && dbs.every((d) => d.cfg.splitBy === BY_SEAT),
    waitingRoom: live.some((n) => n.blockId === "rate_limiter"),
    cached: live.some((n) => n.blockId === "cache"),
  };
}

export const hotshard: Incident<ShardFacts, ShardState> = {
  slug: "hotshard",
  problem: PROBLEM,
  startingDesign,
  briefing: {
    intro: "You run Stagepass, a ticket shop. The biggest tour of the year goes on sale in a minute. You are on call.",
    bullets: [
      "A load balancer and servers.",
      "A database split into shards, one event to a shard.",
      "Buyers hit the servers as fast as they can click.",
    ],
    lookAt: "Look at the design",
  },
  facts,
  initial: (f) => ({ relieved: f.spread || f.waitingRoom }),
  start(state, f) {
    const s: State<ShardState> = note(state, "Sales open. Four million people want seats for the same tour.", "bad");
    if (f.waitingRoom)
      return note({ ...s, minute: 1 }, "The waiting room let buyers in no faster than the database could take them.", "good");
    if (f.spread) return note(s, "Seat holds spread across every shard, and all of them coped.", "good");
    return note(s, "One shard is at 100% and the others are idle. Holds are timing out.", "bad");
  },
  actions: [
    { id: "status", label: "Post a status page update", detail: "Tell buyers what is happening.", minutes: 5 },
    { id: "replicas", label: "Add read replicas", detail: "More copies of the busy shard.", minutes: 30 },
    { id: "shards", label: "Add more shards", detail: "Split the data further.", minutes: 60 },
    { id: "restart", label: "Restart the busy database", detail: "Clear whatever is stuck.", minutes: 10 },
    { id: "cache", label: "Cache the seat map", detail: "Answer page views without the database.", minutes: 20 },
    { id: "waitroom", label: "Put up a waiting room", detail: "Let buyers in a few at a time.", minutes: 15 },
    { id: "bigger", label: "Move the shard to a bigger machine", detail: "Copy it across, then switch over.", minutes: 45 },
    { id: "resplit", label: "Re-split the data by seat", detail: "Rewrite where every row lives, while live.", minutes: 240 },
    { id: "close", label: "Declare the incident over", detail: "Stop the clock and write the post-mortem.", minutes: 0 },
  ],
  blocked(id, s, f) {
    if (id === "cache" && f.cached) return "The seat map is already cached.";
    if ((id === "waitroom" || id === "bigger" || id === "resplit") && s.v.relieved) return "The database is coping.";
    return undefined;
  },
  apply(id, s) {
    switch (id) {
      case "status":
        return note(s, "Status page updated.", "good");
      case "replicas":
        return mistake(s, "The copies can answer reads, but every seat hold is a write and still goes to one machine.");
      case "shards":
        return mistake(s, "The new shards got none of the traffic: the tour is one event, so it stays on one shard.");
      case "restart":
        return mistake(s, "The database came back to the same crowd and fell over again.");
      case "cache":
        return note(s, "Page views no longer reach the database. The holds still swamp it.");
      case "waitroom":
        return note(set(s, { relieved: true }), "Buyers are queued and let in steadily. Holds are going through.", "good");
      case "bigger":
        return note(set(s, { relieved: true }), "The bigger machine is keeping up, for this tour.", "good");
      case "resplit":
        return note(set(s, { relieved: true }), "Holds now spread across every shard.", "good");
      default:
        return s;
    }
  },
  working: (v) => v.relieved,
  plan: () => ["waitroom"],
  stats: (s) => [
    { label: "Busiest shard", value: s.v.relieved ? "Coping" : "100%", ok: s.v.relieved },
    { label: "Seat holds", value: s.v.relieved ? "Going through" : "Timing out", ok: s.v.relieved },
  ],
  evidence: (f, s) => [
    {
      id: "alerts",
      title: "Alerts",
      lines: [
        "10:00:04  seat hold errors 78%",
        s.v.relieved ? "database latency back to normal" : "10:00:09  database latency p99 9 s",
        "07:30:00  info: backup verified",
      ],
    },
    {
      id: "shards",
      title: "Shards",
      lines: f.spread
        ? ["Every shard busy, none full", "Rows are placed by seat"]
        : ["shard 1: 4%   shard 2: 3%   shard 3: 100%   shard 4: 5%", "Rows are placed by event. The tour is on shard 3"],
    },
    { id: "queries", title: "Queries", lines: ["Most time spent waiting on writes: seat holds", "Page views read the seat map"] },
    {
      id: "servers",
      title: "Servers",
      lines: ["CPU 40%", f.waitingRoom ? "Rate limiter: queueing buyers" : "No limit on how fast buyers arrive"],
    },
  ],
  findings(f) {
    const out: Finding[] = [];
    if (f.spread || f.waitingRoom) return out;
    out.push({
      problem: "All the writes for one event went to one shard.",
      fix: "Split the data by seat, so one event uses every shard and each seat still has one home.",
    });
    out.push({
      problem: "Buyers arrived faster than the database could take them.",
      fix: "Put a rate limiter in front as a waiting room.",
    });
    return out;
  },
  tradeoffs(f) {
    const out: string[] = [];
    if (f.spread)
      out.push("Split by seat: showing one event's seat map, or holding seats that sit on different shards, now takes several shards.");
    if (f.waitingRoom) out.push("In a rush, buyers wait their turn in a queue.");
    return out;
  },
  money: { perMinuteDown: 6000, perLost: 0 },
  lostLimits: { b: 1, c: 1 },
};

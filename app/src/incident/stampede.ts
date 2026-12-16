// "The cache came back empty": the database was only ever sized for the reads the cache did not answer.
import { simulate } from "../sim/engine";
import { SURVIVES_ZONE } from "../sim/sizing";
import type { Design, Problem } from "../types";
import { link, money, node, reached, sized, userNode } from "./kit";
import { mistake, note, set } from "./machine";
import type { Facts, Finding, Incident, State } from "./types";

const PROBLEM: Problem = {
  id: "incident_stampede",
  title: "Incident: the cache came back empty",
  difficulty: "medium",
  brief:
    "Harbour News serves 5,000 page reads a second, almost all from a cache. A config push can restart every cache node at once. Change the design so the site stays up while the cache refills, then replay it.",
  constraints: ["About 5,000 requests a second, nearly all reads", "Keep infrastructure under $8,000 a month"],
  traffic: { users: 100000, reqPerUser: 0.05, writeShare: 0.02 },
  latencyTargetMs: 300,
  budget: 8000,
  scenarios: [
    {
      id: "normal",
      title: "Regular day",
      description: "The cache is warm.",
      trafficMultiplier: 1,
      interviewQuestion: "How much of this load does the database ever see?",
    },
    {
      id: "cold",
      title: "Every cache restarts",
      description: "The cache is empty until it fills again.",
      trafficMultiplier: 1,
      failure: { target: { types: ["cache"] }, mode: "flush" },
      interviewQuestion: "A thousand requests miss on the same page at once. What happens to the database?",
    },
  ],
  requirements: [
    { id: "r-normal", text: "A regular day is served in time", check: { type: "scenarioPass", scenario: "normal" } },
    { id: "r-cold", text: "The site survives an empty cache", check: { type: "scenarioPass", scenario: "cold" } },
    { id: "r-budget", text: "Monthly cost stays within $8,000", check: { type: "budget" } },
  ],
  rubric: ["The store can take the reads an empty cache lets through, or something stops them arriving all at once."],
};

function startingDesign(): Design {
  const zone = { survives: SURVIVES_ZONE };
  return sized(
    {
      nodes: [
        userNode(PROBLEM),
        node("lb", "load_balancer", zone),
        node("server", "server", zone),
        node("cache", "cache"),
        node("db", "database", zone),
      ],
      edges: [link("user", "lb"), link("lb", "server"), link("server", "cache"), link("cache", "db")],
    },
    PROBLEM,
  );
}

export interface StampedeFacts extends Facts {
  coalescing: boolean;
  /** the database can take what an empty cache lets through */
  dbCarries: boolean;
  limiter: boolean;
}

export interface StampedeState {
  /** the database has more reads than it can answer */
  flooded: boolean;
  shed: boolean;
  warm: boolean;
  coalescing: boolean;
}

function facts(design: Design): StampedeFacts {
  const live = reached(design);
  return {
    ...money(design, PROBLEM),
    coalescing: live.some((n) => n.blockId === "cache" && !!n.cfg.requestCoalescing),
    dbCarries: simulate(design, PROBLEM, PROBLEM.scenarios[1]).served >= 0.97,
    limiter: live.some((n) => n.blockId === "rate_limiter"),
  };
}

export const stampede: Incident<StampedeFacts, StampedeState> = {
  slug: "stampede",
  problem: PROBLEM,
  startingDesign,
  briefing: {
    intro: "You look after Harbour News: about 5,000 page reads a second. It has been quiet for months. You are on call.",
    bullets: [
      "A load balancer and servers.",
      "A cache that answers nine reads in ten.",
      "A database sized for the one read in ten that gets past it.",
    ],
    lookAt: "Look at the design",
  },
  facts,
  initial: (f) => ({ flooded: !f.dbCarries, shed: false, warm: f.dbCarries, coalescing: f.coalescing }),
  start(state, f) {
    const s: State<StampedeState> = note(state, "A config push restarts every cache node at once. They come back empty.", "bad");
    return f.dbCarries
      ? note({ ...s, minute: 3 }, "The database took the extra reads, and the cache filled itself back up.", "good")
      : note(s, "Every read now goes to the database. It cannot keep up, and pages are timing out.", "bad");
  },
  actions: [
    { id: "status", label: "Post a status page update", detail: "Tell readers what is happening.", minutes: 5 },
    { id: "restart", label: "Restart the cache", detail: "Give it a clean start.", minutes: 10 },
    { id: "servers", label: "Add application servers", detail: "More machines to handle the pile of requests.", minutes: 10 },
    {
      id: "shed",
      label: "Turn most visitors away",
      detail: "Serve a holding page so the database can recover.",
      minutes: (f) => (f.limiter ? 2 : 10),
    },
    { id: "replicas", label: "Add database read replicas", detail: "Copy the data to more machines that can answer reads.", minutes: 45 },
    { id: "coalesce", label: "Ship request coalescing", detail: "One request per missing page goes to the database.", minutes: 30 },
    { id: "warm", label: "Warm the cache", detail: "Load the busiest pages into it ahead of readers.", minutes: 15 },
    { id: "open", label: "Let everyone back in", detail: "Take the holding page down.", minutes: 5 },
    { id: "close", label: "Declare the incident over", detail: "Stop the clock and write the post-mortem.", minutes: 0 },
  ],
  blocked(id, s) {
    switch (id) {
      case "coalesce":
        return s.v.coalescing ? "Already in place." : undefined;
      case "open":
        return s.v.shed ? undefined : "Nobody is being turned away.";
      case "warm":
        return s.v.warm ? "The cache is already warm." : undefined;
      default:
        return undefined;
    }
  },
  apply(id, s, f) {
    switch (id) {
      case "status":
        return note(s, "Status page updated.", "good");
      case "restart":
        return mistake(set(s, { warm: false }), "Restarting the cache emptied it again. Anything it had re-learned was lost.");
      case "servers":
        return mistake(s, "More servers sent the struggling database even more requests at once.");
      case "shed":
        return note(set(s, { shed: true, flooded: false }), "Most visitors now see a holding page. The database is recovering.");
      case "replicas":
        return note(set(s, { flooded: false }), "New read replicas are answering. The database is keeping up.", "good");
      case "coalesce":
        return note(set(s, { coalescing: true, flooded: false }), "Duplicate misses now wait for one answer. The load falls.", "good");
      case "warm":
        return s.v.flooded
          ? mistake(s, "The warming job was one more flood of reads on a database that was already drowning.")
          : note(set(s, { warm: true }), "The busiest pages are back in the cache.", "good");
      case "open":
        return s.v.warm || f.dbCarries
          ? note(set(s, { shed: false }), "Everyone is back in.", "good")
          : mistake(set(s, { shed: false, flooded: true }), "Everyone came back to a cold cache, and the database fell over again.");
      default:
        return s;
    }
  },
  working: (v) => !v.shed && !v.flooded,
  plan: () => ["shed", "warm", "open"],
  stats: (s) => [
    { label: "Database", value: s.v.flooded ? "Overloaded" : "Keeping up", ok: !s.v.flooded },
    { label: "Cache", value: s.v.warm ? "Warm" : "Cold", ok: s.v.warm },
    { label: "Visitors", value: s.v.shed ? "Mostly turned away" : "All let in", ok: !s.v.shed },
  ],
  evidence: (f, s) => [
    {
      id: "alerts",
      title: "Alerts",
      lines: [
        "09:00:05  cache hit ratio 90% -> 0%",
        "09:00:20  database connections at limit",
        "09:00:41  page load error rate climbing",
        "08:12:00  warning: log disk 70% full",
      ],
    },
    {
      id: "database",
      title: "Database",
      lines: [
        s.v.flooded ? "CPU 100%, queries queueing" : "Queries answering normally",
        "Reads before 09:00: about 500 a second. Reads arriving now: about 5,000 a second",
        "Writes unchanged",
      ],
    },
    {
      id: "cache",
      title: "Cache",
      lines: [
        "All nodes restarted 09:00:00 by config push #88",
        s.v.warm ? "Busiest pages loaded" : "Keys held: almost none",
        s.v.coalescing
          ? "Request coalescing: on"
          : "Request coalescing: off. The front page was fetched from the database 800 times in one second",
      ],
    },
    {
      id: "servers",
      title: "Servers",
      lines: ["CPU low: they are waiting on the database", f.limiter ? "Rate limiter: ready" : "No rate limiter in front"],
    },
  ],
  findings(f) {
    const out: Finding[] = [];
    if (f.dbCarries) return out;
    out.push({
      problem: "The database could only take the reads the cache let through.",
      fix: "Size the database for spikes (Large), so an empty cache is survivable.",
    });
    if (!f.coalescing)
      out.push({
        problem: "Thousands of requests fetched the same missing page at the same moment.",
        fix: "Turn on request coalescing on the cache. With it, a Medium database is enough.",
      });
    if (!f.limiter)
      out.push({
        problem: "Holding visitors back meant deploying a holding page by hand.",
        fix: "A rate limiter in front lets you shed load in a couple of minutes.",
      });
    return out;
  },
  money: { perMinuteDown: 3000, perLost: 0 },
  lostLimits: { b: 1, c: 1 },
};

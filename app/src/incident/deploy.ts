// "The Friday deploy": a new build charges cards and then fails to save the order.
import { SURVIVES_ZONE } from "../sim/sizing";
import type { Design, Problem } from "../types";
import { link, money, node, reached, sized, userNode } from "./kit";
import { count, mistake, note, set } from "./machine";
import type { Facts, Finding, Incident, State } from "./types";

export const CANARY = "To 5% of servers first";
export const ALL_AT_ONCE = "To every server at once";
export const KEPT = "Keep the last build ready";
export const REBUILD = "Rebuild it from source";

const PROBLEM: Problem = {
  id: "incident_deploy",
  title: "Incident: the Friday deploy",
  difficulty: "medium",
  brief:
    "Marigold Grocery ships several builds a week. One of them will be broken. Change the design so a bad build reaches few shoppers, is undone quickly and never charges anyone twice, then replay it.",
  constraints: ["About 1,500 requests a second, some of them checkouts that charge a card", "Keep infrastructure under $8,000 a month"],
  traffic: { users: 50000, reqPerUser: 0.03, writeShare: 0.1 },
  latencyTargetMs: 400,
  budget: 8000,
  scenarios: [
    {
      id: "normal",
      title: "Regular day",
      description: "Shoppers browse and check out.",
      trafficMultiplier: 1,
      interviewQuestion: "A checkout times out and the shopper taps Pay again. What happens?",
    },
  ],
  requirements: [
    { id: "r-normal", text: "A regular day is served in time", check: { type: "scenarioPass", scenario: "normal" } },
    { id: "r-budget", text: "Monthly cost stays within $8,000", check: { type: "budget" } },
  ],
  rubric: ["Releases go out gradually, the last good build is one step away, and a retried checkout cannot charge twice."],
};

function startingDesign(): Design {
  const zone = { survives: SURVIVES_ZONE };
  return sized(
    {
      nodes: [
        userNode(PROBLEM),
        node("lb", "load_balancer", zone),
        node("server", "server", { ...zone, releases: ALL_AT_ONCE, rollback: REBUILD }),
        node("db", "database", zone),
      ],
      edges: [link("user", "lb"), link("lb", "server"), link("server", "db")],
    },
    PROBLEM,
  );
}

export interface DeployFacts extends Facts {
  canary: boolean;
  buildKept: boolean;
  idempotent: boolean;
}

export interface DeployState {
  fixed: boolean;
  paused: boolean;
}

/** How many shoppers a minute are charged without getting an order. */
const CHARGES_PER_MINUTE = 30;
/** How long the build was out before anyone was paged. */
const BEFORE_PAGE = 10;

function facts(design: Design): DeployFacts {
  const servers = reached(design).filter((n) => n.blockId === "server" || n.blockId === "service");
  const every = (test: (cfg: Record<string, unknown>) => boolean) => servers.length > 0 && servers.every((n) => test(n.cfg));
  return {
    ...money(design, PROBLEM),
    canary: every((c) => c.releases === CANARY),
    buildKept: every((c) => c.rollback === KEPT),
    idempotent: every((c) => !!c.idempotencyKeys),
  };
}

export const deploy: Incident<DeployFacts, DeployState> = {
  slug: "deploy",
  problem: PROBLEM,
  startingDesign,
  briefing: {
    intro: "You work on checkout at Marigold Grocery. It is Friday afternoon, and a new build has just gone out. You are on call.",
    bullets: [
      "A load balancer, servers and a database.",
      "A release goes to every server at once.",
      "Going back means building the old version again.",
    ],
    lookAt: "Look at the design",
  },
  facts,
  initial: () => ({ fixed: false, paused: false }),
  start(state, f) {
    if (f.canary) {
      const lost = f.idempotent ? 0 : Math.round(3 * CHARGES_PER_MINUTE * 0.05);
      const s: State<DeployState> = note(state, "Build 231 goes to 5% of servers. Its checkouts start failing.", "bad");
      return note(
        set({ ...s, minute: 3, lost }, { fixed: true }),
        `The error check stopped the release and put the 5% back. ${lost ? `${count(lost)} shoppers were charged twice.` : "Nobody was charged twice."}`,
        "good",
      );
    }
    const lost = f.idempotent ? 0 : BEFORE_PAGE * CHARGES_PER_MINUTE;
    return note(
      { ...state, lost },
      `Build 231 went to every server ${BEFORE_PAGE} minutes ago. Checkouts charge the card and then fail, and shoppers retry.`,
      "bad",
    );
  },
  actions: [
    { id: "status", label: "Post a status page update", detail: "Tell shoppers what is happening.", minutes: 5 },
    { id: "pause", label: "Pause checkout", detail: "Stop taking payments until it is fixed.", minutes: 2 },
    {
      id: "rollback",
      label: "Roll back build 231",
      detail: "Put the previous version on every server.",
      minutes: (f) => (f.buildKept ? 5 : 45),
    },
    { id: "restart", label: "Restart the servers", detail: "Turn them off and on again.", minutes: 10 },
    { id: "servers", label: "Add application servers", detail: "In case they are overloaded.", minutes: 10 },
    { id: "restoredb", label: "Restore the database to this morning", detail: "Go back to before the bad orders.", minutes: 90 },
    { id: "refund", label: "Refund double charges", detail: "Match the card provider's records against orders.", minutes: 30 },
    { id: "close", label: "Declare the incident over", detail: "Stop the clock and write the post-mortem.", minutes: 0 },
  ],
  blocked(id, s) {
    switch (id) {
      case "pause":
      case "rollback":
        return s.v.fixed ? "The bad build is gone." : undefined;
      case "refund":
        return !s.v.fixed && !s.v.paused ? "Charges are still happening." : s.lost === 0 ? "Nobody was charged twice." : undefined;
      default:
        return undefined;
    }
  },
  apply(id, s, f, minutes) {
    // shoppers go on being charged for as long as checkout is open and broken
    const open = !s.v.fixed && !s.v.paused && !f.idempotent;
    const t = open ? { ...s, lost: s.lost + minutes * CHARGES_PER_MINUTE } : s;
    switch (id) {
      case "status":
        return note(t, "Status page updated.", "good");
      case "pause":
        return note(set(t, { paused: true }), "Checkout is paused. No new charges.");
      case "rollback":
        return note(set(t, { fixed: true, paused: false }), "The previous build is back, and checkout works.", "good");
      case "restart":
        return mistake(t, "The restarted servers came back running the same broken build.");
      case "servers":
        return mistake(t, "New servers started with the broken build too. Capacity was never the problem.");
      case "restoredb":
        return mistake(
          { ...t, lost: t.lost + 500 },
          "Restoring the database deleted every good order placed today. Those shoppers paid and have nothing.",
        );
      case "refund": {
        const back = Math.round(t.lost * 0.95);
        return note({ ...t, lost: t.lost - back }, `${count(back)} charges refunded. ${count(t.lost - back)} cannot be matched.`, "good");
      }
      default:
        return t;
    }
  },
  working: (v) => v.fixed && !v.paused,
  plan: () => ["rollback"],
  stats: (s) => [
    { label: "Build", value: s.v.fixed ? "Previous (230)" : "231 (new)", ok: s.v.fixed },
    { label: "Checkout", value: s.v.paused ? "Paused" : s.v.fixed ? "Working" : "Failing", ok: s.v.fixed && !s.v.paused },
    { label: "Charged twice", value: count(s.lost), ok: s.lost === 0 },
  ],
  evidence: (f, s) => [
    {
      id: "alerts",
      title: "Alerts",
      lines: [
        "15:40:00  checkout error rate 92%",
        "15:41:10  card provider: unusual number of repeat charges",
        "15:41:30  on-call paged: you",
        "11:05:00  info: nightly report finished late",
      ],
    },
    {
      id: "deploys",
      title: "Deploys",
      lines: [
        "15:30  build 231: new order table format",
        f.canary ? "Released to 5% of servers first" : "Released to every server at once",
        f.buildKept ? "Build 230 is still on every server, one switch away" : "Build 230 was removed; rebuilding takes about 45 minutes",
      ],
    },
    {
      id: "logs",
      title: "Server logs",
      lines: [
        "charge ok  ->  save order FAILED: column 'slot' does not exist",
        f.idempotent ? "retry: same payment key, not charged again" : "retry: charged again",
        s.v.fixed ? "errors stopped" : "errors continuing",
      ],
    },
    { id: "servers", title: "Servers", lines: ["CPU and memory normal", "Database healthy"] },
  ],
  findings(f) {
    const out: Finding[] = [];
    const add = (problem: string, fix: string) => out.push({ problem, fix });
    if (!f.canary) add("The broken build reached every shopper at once.", "Release to 5% of servers first, and stop if errors rise.");
    if (!f.canary && !f.buildKept) add("Going back meant rebuilding the old version.", "Keep the last build ready on the servers.");
    if (!f.idempotent) add("A retried checkout charged the card again.", "Deduplicate retries with idempotency keys on the servers.");
    return out;
  },
  lostLabel: "Double charges not refunded",
  money: { perMinuteDown: 4000, perLost: 60 },
  lostLimits: { b: 500, c: 2000 },
};

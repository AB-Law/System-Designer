// "The message that would not die": one malformed job crashes every worker that picks it up, forever.
import { SURVIVES_ZONE } from "../sim/sizing";
import type { Design, Problem } from "../types";
import { link, money, node, reached, sized, userNode } from "./kit";
import { count, mistake, note, set } from "./machine";
import type { Facts, Finding, Incident, State } from "./types";

export const FOREVER = "Retry forever";
export const SET_ASIDE = "Set it aside after 3 tries";

const PROBLEM: Problem = {
  id: "incident_queue",
  title: "Incident: the message that would not die",
  difficulty: "medium",
  brief:
    "Parcel Post texts people when their delivery moves. The texts go through a queue. One bad message must not be able to stop the rest: change the design, then replay it.",
  constraints: ["About 500 delivery updates a second", "Keep infrastructure under $6,000 a month"],
  traffic: { users: 25000, reqPerUser: 0.02, writeShare: 0.2 },
  latencyTargetMs: 300,
  budget: 6000,
  scenarios: [
    {
      id: "normal",
      title: "Regular day",
      description: "Updates arrive and texts go out.",
      trafficMultiplier: 1,
      interviewQuestion: "A worker crashes halfway through a message. Where does that message go?",
    },
  ],
  requirements: [
    { id: "r-normal", text: "A regular day is served in time", check: { type: "scenarioPass", scenario: "normal" } },
    { id: "r-budget", text: "Monthly cost stays within $6,000", check: { type: "budget" } },
  ],
  rubric: ["A message that keeps failing is set aside, and processing one twice does no harm."],
};

function startingDesign(): Design {
  const zone = { survives: SURVIVES_ZONE };
  return sized(
    {
      nodes: [
        userNode(PROBLEM),
        node("lb", "load_balancer", zone),
        node("server", "server", zone),
        node("db", "database", zone),
        node("queue", "queue", { ...zone, deadLetter: FOREVER }),
        node("worker", "worker", zone),
        node("sms", "third_party", { capacity: 2000 }),
      ],
      edges: [
        link("user", "lb"),
        link("lb", "server"),
        link("server", "db"),
        link("server", "queue", "async"),
        link("queue", "worker"),
        link("worker", "sms"),
      ],
    },
    PROBLEM,
  );
}

export interface QueueFacts extends Facts {
  setAside: boolean;
  autoscale: boolean;
  idempotent: boolean;
}

export interface QueueState {
  /** the bad message is still being handed to workers */
  poison: boolean;
  caughtUp: boolean;
}

function facts(design: Design): QueueFacts {
  const live = reached(design);
  const every = (blockId: string, test: (cfg: Record<string, unknown>) => boolean) => {
    const found = live.filter((n) => n.blockId === blockId);
    return found.length > 0 && found.every((n) => test(n.cfg));
  };
  return {
    ...money(design, PROBLEM),
    setAside: every("queue", (c) => c.deadLetter === SET_ASIDE),
    autoscale: every("worker", (c) => !!c.autoscale),
    idempotent: every("worker", (c) => !!c.idempotent),
  };
}

const PER_MINUTE = 100;
/** texts in flight when a worker dies are handed out again */
const REPEATS = 400;

export const backlog: Incident<QueueFacts, QueueState> = {
  slug: "queue",
  problem: PROBLEM,
  startingDesign,
  briefing: {
    intro: "You keep the delivery texts going at Parcel Post. Customers have started asking why theirs stopped. You are on call.",
    bullets: [
      "Servers put each update on a queue.",
      "Workers take from it and send the text.",
      "A message that fails is put back and tried again.",
    ],
    lookAt: "Look at the design",
  },
  facts,
  initial: (f) => ({ poison: !f.setAside, caughtUp: f.setAside }),
  start(state, f) {
    const s: State<QueueState> = note(
      state,
      "A message with an emoji in a postcode reaches the queue. The worker that takes it crashes.",
      "bad",
    );
    return f.setAside
      ? note({ ...s, minute: 2 }, "After three tries the queue set the message aside. Texts carried on.", "good")
      : note(s, "The message goes back on the queue and crashes the next worker, and the next. No texts are going out.", "bad");
  },
  actions: [
    { id: "status", label: "Post a status page update", detail: "Tell customers texts are delayed.", minutes: 5 },
    { id: "restart", label: "Restart the workers", detail: "Bring the crashed ones back.", minutes: 5 },
    { id: "workers", label: "Add more workers", detail: "Work through the backlog faster.", minutes: 10 },
    { id: "setaside", label: "Pull the bad message out", detail: "Find it and move it somewhere safe.", minutes: 20 },
    { id: "patch", label: "Ship a fix for the bad input", detail: "Teach the worker to read it.", minutes: 45 },
    { id: "purge", label: "Empty the queue", detail: "Throw away everything waiting.", minutes: 5 },
    { id: "drain", label: "Let the workers catch up", detail: "Wait for the backlog to clear.", minutes: (f) => (f.autoscale ? 5 : 40) },
    { id: "close", label: "Declare the incident over", detail: "Stop the clock and write the post-mortem.", minutes: 0 },
  ],
  blocked(id, s) {
    switch (id) {
      case "setaside":
      case "patch":
      case "purge":
        return s.v.poison ? undefined : "The bad message is gone.";
      case "drain":
        return s.v.poison ? "Nothing gets through while the bad message is there." : s.v.caughtUp ? "Already caught up." : undefined;
      default:
        return undefined;
    }
  },
  apply(id, s, f) {
    switch (id) {
      case "status":
        return note(s, "Status page updated.", "good");
      case "restart": {
        if (!s.v.poison) return note(s, "Workers restarted.");
        const lost = f.idempotent ? 0 : REPEATS;
        const again = lost ? ` ${count(lost)} texts were sent twice.` : "";
        return mistake({ ...s, lost: s.lost + lost }, `The workers took the same message and crashed again.${again}`);
      }
      case "workers":
        return s.v.poison
          ? mistake(s, "The new workers took the same message and crashed too.")
          : note(set(s, { caughtUp: true }), "The extra workers cleared the backlog.", "good");
      case "setaside":
        return note(set(s, { poison: false }), "The bad message is parked. Workers stay up.", "good");
      case "patch":
        return note(set(s, { poison: false }), "The fixed worker reads the message and carries on.", "good");
      case "purge": {
        const lost = s.minute * PER_MINUTE;
        return mistake(
          set({ ...s, lost: s.lost + lost }, { poison: false, caughtUp: true }),
          `Emptying the queue threw away ${count(lost)} texts that were waiting to be sent.`,
        );
      }
      case "drain":
        return note(set(s, { caughtUp: true }), "The backlog has cleared.", "good");
      default:
        return s;
    }
  },
  working: (v) => !v.poison && v.caughtUp,
  plan: (f) => ["setaside", f.autoscale ? "drain" : "workers"],
  stats: (s) => [
    { label: "Workers", value: s.v.poison ? "Crash looping" : "Running", ok: !s.v.poison },
    { label: "Backlog", value: s.v.caughtUp ? "Clear" : `${count((s.minute + 10) * PER_MINUTE)} waiting`, ok: s.v.caughtUp },
    { label: "Lost or repeated", value: count(s.lost), ok: s.lost === 0 },
  ],
  evidence: (f, s) => [
    {
      id: "alerts",
      title: "Alerts",
      lines: [
        "11:20:02  texts sent per minute: 0",
        "11:20:30  queue: oldest message age rising",
        "11:21:00  worker restarts: 140 in one minute",
        "09:00:00  info: certificate renewed",
      ],
    },
    {
      id: "queue",
      title: "Queue",
      lines: [
        s.v.poison ? "Message 8841-c delivered 312 times, never acknowledged" : "Message 8841-c parked",
        f.setAside ? "Failed messages are set aside after 3 tries" : "Failed messages are retried with no limit",
      ],
    },
    {
      id: "workers",
      title: "Workers",
      lines: [
        "panic: cannot parse postcode in message 8841-c",
        f.autoscale ? "Autoscaling: on" : "Autoscaling: off",
        f.idempotent ? "Already-sent texts are skipped" : "A redelivered text is sent again",
      ],
    },
    { id: "provider", title: "Text provider", lines: ["Healthy. Receiving nothing from you."] },
  ],
  findings(f) {
    const out: Finding[] = [];
    const add = (problem: string, fix: string) => out.push({ problem, fix });
    if (!f.setAside) add("One bad message was retried forever.", "Set the queue to put a message aside after a few failures.");
    if (!f.setAside && !f.autoscale) add("The backlog drained at the everyday rate.", "Let the workers scale out under load.");
    if (!f.setAside && !f.idempotent) add("Messages handed out again were sent again.", "Make the workers idempotent.");
    return out;
  },
  lostLabel: "Texts lost or sent twice",
  money: { perMinuteDown: 500, perLost: 2 },
  lostLimits: { b: 500, c: 5000 },
};

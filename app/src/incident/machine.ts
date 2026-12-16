// The incident as a pure state machine. The design decides what is already in place when the region goes; the player's
// actions do the rest, each costing simulated minutes. Nothing here draws anything.
import { analyze } from "../sim/analyze";
import { simulate } from "../sim/engine";
import { SYNC, copyRegions, regionId } from "../sim/regions";
import type { Design, Problem } from "../types";
import { AUTOMATIC, CONTINUOUS, STORY } from "./quake";

/** What the design gives you on the day. */
export interface Facts {
  /** the primary database was in the lost region */
  primaryLost: boolean;
  /** a live copy of the data exists outside the lost region */
  copy: boolean;
  sync: boolean;
  autoFailover: boolean;
  continuousBackups: boolean;
  /** application servers already run in Europe */
  euServers: boolean;
  /** and they can carry everyone */
  euCapacity: boolean;
  /** health checks move buyers to Europe by themselves */
  autoRouting: boolean;
  monthlyCost: number;
  budget?: number;
}

export function facts(design: Design, problem: Problem): Facts {
  const home = regionId(problem.regions?.home);
  const at = (cfg: Record<string, unknown>) => regionId(cfg.region, home);
  const reached = new Set<string>();
  const queue = design.nodes.filter((n) => n.blockId === "user").map((n) => n.id);
  while (queue.length) {
    const id = queue.pop()!;
    for (const e of design.edges)
      if (e.source === id && !reached.has(e.target)) {
        reached.add(e.target);
        queue.push(e.target);
      }
  }
  const live = design.nodes.filter((n) => reached.has(n.id));
  const dbs = live.filter((n) => n.blockId === "database");
  const primary = dbs.find((d) => at(d.cfg) === "us") ?? dbs[0];
  const primaryLost = !!primary && at(primary.cfg) === "us";
  const copy = !!primary && (!primaryLost || copyRegions(primary.cfg, "us").length > 0);
  const euServers = live.some((n) => (n.blockId === "server" || n.blockId === "service") && at(n.cfg) === "eu");

  // could Europe carry everyone? Grow what autoscaling would grow, assume the data is there, and lose US East
  const failover: Design = {
    ...design,
    nodes: design.nodes.map((n) => {
      if (n.id === primary?.id && !copy) return { ...n, cfg: { ...n.cfg, replicaRegions: ["Europe"] } };
      if (n.cfg.autoscale && at(n.cfg) === "eu") return { ...n, cfg: { ...n.cfg, replicas: n.cfg.maxReplicas ?? n.cfg.replicas } };
      return n;
    }),
  };
  const quake = problem.scenarios.find((s) => s.failure?.target.region)!;
  const euCapacity = euServers && simulate(failover, problem, quake).served >= 0.97;

  const run = analyze(design, problem);
  return {
    primaryLost,
    copy,
    sync: primary?.cfg.replication === SYNC,
    autoFailover: primary?.cfg.failover === AUTOMATIC,
    continuousBackups: primary?.cfg.backups === CONTINUOUS,
    euServers,
    euCapacity,
    autoRouting: live.some((n) => n.blockId === "load_balancer" && at(n.cfg) === "eu" && n.cfg.healthChecks !== false),
    monthlyCost: run.cost,
    budget: problem.budget,
  };
}

export type ActionId =
  "status" | "rollback" | "promote" | "restore" | "fence" | "servers" | "scale" | "repoint" | "reconcile" | "wait" | "close";

export interface LogEntry {
  minute: number;
  text: string;
  tone: "info" | "good" | "bad";
}

export interface State {
  minute: number;
  /** how the database Europe is using came to be there */
  data: "none" | "promoted" | "restored" | "original";
  lostOrders: number;
  reconciled: boolean;
  fenced: boolean;
  servers: "none" | "partial" | "full";
  routed: boolean;
  /** minute at which orders worked again */
  restoredAt?: number;
  closed: boolean;
  log: LogEntry[];
  taken: ActionId[];
  /** things the player did that made it worse */
  mistakes: string[];
}

export interface Action {
  id: ActionId;
  label: string;
  detail: string;
  minutes: number;
}

export const ACTIONS: Action[] = [
  { id: "status", label: "Post a status page update", detail: "Tell buyers what is happening.", minutes: 5 },
  { id: "rollback", label: "Roll back this morning's deploy", detail: "Put the previous build back.", minutes: 20 },
  { id: "promote", label: "Promote the Europe copy", detail: "Make the copy the primary, so it takes writes.", minutes: 10 },
  { id: "restore", label: "Restore a backup in Europe", detail: "Build a new database from the last backup.", minutes: 90 },
  { id: "fence", label: "Fence off the old primary", detail: "Stop US East taking writes if it comes back.", minutes: 5 },
  { id: "servers", label: "Start servers in Europe", detail: "Launch the application from its last image.", minutes: 30 },
  { id: "scale", label: "Add capacity in Europe", detail: "Grow the servers and database there to carry everyone.", minutes: 10 },
  { id: "repoint", label: "Point buyers at Europe", detail: "Change DNS so all traffic goes there.", minutes: 15 },
  { id: "reconcile", label: "Replay orders from payment records", detail: "Rebuild missing orders from the card provider.", minutes: 45 },
  { id: "wait", label: "Wait for US East to return", detail: "Change nothing until the region is back.", minutes: STORY.regionBackMinutes },
  { id: "close", label: "Declare the incident over", detail: "Stop the clock and write the post-mortem.", minutes: 0 },
];

const working = (s: State) => s.data !== "none" && s.servers === "full" && s.routed;

function note(s: State, text: string, tone: LogEntry["tone"] = "info"): State {
  return { ...s, log: [...s.log, { minute: s.minute, text, tone }] };
}
function mark(s: State): State {
  if (s.restoredAt !== undefined || !working(s)) return s;
  return note({ ...s, restoredAt: s.minute }, "Orders are going through again.", "good");
}
const lostSince = (seconds: number) => Math.round(seconds * STORY.ordersPerSec);
const count = (n: number) => n.toLocaleString("en-US");

/** The moment of the quake: whatever the design does on its own has already happened. */
export function start(f: Facts): State {
  let s: State = {
    minute: 0,
    data: f.primaryLost ? "none" : "original",
    lostOrders: 0,
    reconciled: false,
    fenced: !f.primaryLost,
    servers: f.euServers ? (f.euCapacity ? "full" : "partial") : "none",
    routed: false,
    closed: false,
    log: [],
    taken: [],
    mistakes: [],
  };
  s = note(s, "Magnitude 7.1 earthquake. US East stops answering: power and network are gone.", "bad");
  if (f.autoRouting && f.euServers) {
    s = note({ ...s, routed: true, minute: 1 }, "Health checks failed in US East, and buyers were sent to Europe automatically.", "good");
  }
  if (f.primaryLost && f.copy && f.autoFailover) {
    const lost = f.sync ? 0 : lostSince(STORY.lagSeconds);
    s = note(
      { ...s, data: "promoted", fenced: true, lostOrders: lost, minute: 2 },
      `The Europe copy was promoted automatically and the old primary fenced off. ${lost ? `${count(lost)} recent orders had not reached it.` : "No orders were lost."}`,
      lost ? "info" : "good",
    );
  }
  return mark(s);
}

/** Why an action cannot be taken now; undefined when it can (even if it is a bad idea). */
export function blocked(id: ActionId, s: State, f: Facts): string | undefined {
  if (s.closed) return "The incident is over.";
  if (s.taken.includes(id)) return "Already done.";
  switch (id) {
    case "promote":
      return !f.copy || !f.primaryLost ? "There is no copy to promote." : s.data !== "none" ? "Europe already has a primary." : undefined;
    case "restore":
      return f.primaryLost ? undefined : "The primary is fine.";
    case "fence":
      return s.fenced ? "Already fenced off." : undefined;
    case "servers":
      return s.servers === "none" ? undefined : "Servers already run in Europe.";
    case "scale":
      return s.servers === "partial"
        ? undefined
        : s.servers === "none"
          ? "Nothing runs in Europe yet."
          : "Europe can already carry everyone.";
    case "repoint":
      return s.routed ? "Buyers already reach Europe." : undefined;
    case "reconcile":
      return s.data === "none" ? "There is no database to put orders in." : s.lostOrders === 0 ? "No orders are missing." : undefined;
    case "wait":
      return s.restoredAt !== undefined ? "Orders already work." : undefined;
    case "close":
      return s.restoredAt === undefined ? "Orders still do not work." : undefined;
    default:
      return undefined;
  }
}

export function act(state: State, id: ActionId, f: Facts): State {
  if (blocked(id, state, f)) return state;
  const action = ACTIONS.find((a) => a.id === id)!;
  let s: State = { ...state, minute: state.minute + action.minutes, taken: [...state.taken, id] };
  const mistake = (text: string) => {
    s = note({ ...s, mistakes: [...s.mistakes, text] }, text, "bad");
  };
  switch (id) {
    case "status":
      s = note(s, "Status page updated. Support calls slow down.", "good");
      break;
    case "rollback":
      mistake("The deploy was not the cause: rolling it back changed nothing and cost 20 minutes.");
      break;
    case "promote": {
      const lost = f.sync ? 0 : lostSince(STORY.lagSeconds);
      s = note(
        { ...s, data: "promoted", lostOrders: s.lostOrders + lost },
        `The Europe copy is now the primary. ${lost ? `It was ${STORY.lagSeconds} seconds behind: ${count(lost)} orders are missing.` : "It had every order."}`,
        lost ? "info" : "good",
      );
      break;
    }
    case "restore": {
      const age = f.continuousBackups ? 300 : STORY.backupAgeHours * 3600;
      const over = s.data === "promoted";
      s = { ...s, data: "restored", lostOrders: lostSince(age), reconciled: false };
      if (over) mistake(`The backup overwrote the good Europe copy. ${count(s.lostOrders)} orders are now missing.`);
      else
        s = note(
          s,
          `Database rebuilt from a backup ${f.continuousBackups ? "5 minutes" : `${STORY.backupAgeHours} hours`} old: ${count(s.lostOrders)} orders are missing.`,
          "bad",
        );
      break;
    }
    case "fence":
      s = note({ ...s, fenced: true }, "US East is fenced off: it cannot take writes when it comes back.", "good");
      break;
    case "servers":
      s = note({ ...s, servers: "full" }, "Servers are running in Europe.", "good");
      break;
    case "scale":
      s = note({ ...s, servers: "full" }, "Europe now has enough capacity for everyone.", "good");
      break;
    case "repoint":
      s = { ...s, routed: true };
      if (s.data === "none" || s.servers !== "full")
        mistake("Buyers were sent to Europe before it could serve them: payments were taken for orders that then failed.");
      else s = note(s, "Buyers now reach Europe.", "good");
      break;
    case "reconcile": {
      const back = Math.round(s.lostOrders * 0.9);
      s = note(
        { ...s, lostOrders: s.lostOrders - back, reconciled: true },
        `${count(back)} orders rebuilt from payment records. ${count(s.lostOrders - back)} cannot be matched.`,
        "good",
      );
      break;
    }
    case "wait":
      s = note(
        { ...s, data: "original", servers: "full", routed: true, fenced: true, lostOrders: 0 },
        "US East is back. Its disks survived, so nothing was lost.",
      );
      break;
    case "close":
      s = { ...s, closed: true };
      if (!s.fenced)
        mistake(
          "US East came back still believing it was the primary and took writes. The two databases now disagree about who owns which seats.",
        );
      break;
  }
  return mark(s);
}

export interface Finding {
  problem: string;
  /** the design change that removes it */
  fix: string;
}

export interface Report {
  minutesDown: number;
  lostOrders: number;
  dollars: number;
  grade: "A" | "B" | "C" | "D";
  /** the quickest this design could have recovered */
  bestMinutes: number;
  findings: Finding[];
  mistakes: string[];
}

/** The shortest road back with this design: only the steps it forces on a person. */
export function bestPlan(f: Facts): ActionId[] {
  let s = start(f);
  const plan: ActionId[] = [];
  const order: ActionId[] = [f.copy ? "promote" : "restore", "fence", "servers", "scale", "repoint"];
  for (const id of order) {
    if (s.restoredAt !== undefined) break;
    if (blocked(id, s, f)) continue;
    s = act(s, id, f);
    plan.push(id);
  }
  return plan;
}

export function report(s: State, f: Facts): Report {
  const minutesDown = s.restoredAt ?? s.minute;
  const penalty = s.mistakes.length * 20000;
  const dollars = Math.round((minutesDown * 60 * STORY.ordersPerSec + s.lostOrders) * STORY.dollarsPerOrder + penalty);
  const grade =
    minutesDown <= 5 && s.lostOrders === 0 && !s.mistakes.length
      ? "A"
      : minutesDown <= 30 && s.lostOrders < 1000
        ? "B"
        : minutesDown <= 90 && s.lostOrders < 10000
          ? "C"
          : "D";
  const findings: Finding[] = [];
  const add = (problem: string, fix: string) => findings.push({ problem, fix });
  if (!f.euServers)
    add(
      "No servers were running in Europe, so someone had to build them.",
      "Run servers in Europe all the time, behind their own load balancer.",
    );
  else if (!f.euCapacity)
    add(
      "What was left could not carry everyone: it was sized for a normal day with US East helping.",
      "Build the Europe servers and the database for spikes (Medium), so one region can take both.",
    );
  if (!f.autoRouting)
    add(
      "Buyers stayed pointed at a region that was gone until someone moved them.",
      "Put a load balancer with health checks in Europe and connect buyers to it.",
    );
  if (f.primaryLost && !f.copy) add("The only live data was in the lost region.", "Keep a copy of the database in Europe.");
  else if (f.primaryLost && !f.autoFailover)
    add("A person had to decide to promote the copy.", "Set the database's failover to Automatic.");
  if (f.primaryLost && f.copy && !f.sync)
    add(
      "The copy was behind: the newest orders existed only in US East.",
      "Replicate synchronously. Every order then waits for Europe to confirm it.",
    );
  if (f.primaryLost && !f.copy && !f.continuousBackups) add("The last backup was from the night before.", "Back up every 5 minutes.");
  return { minutesDown, lostOrders: s.lostOrders, dollars, grade, bestMinutes: minutesAfter(f), findings, mistakes: s.mistakes };
}

function minutesAfter(f: Facts): number {
  const end = bestPlan(f).reduce((s, id) => act(s, id, f), start(f));
  return end.restoredAt ?? end.minute;
}

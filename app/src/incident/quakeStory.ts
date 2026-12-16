// The rules of the quake: what the design already does when the region goes, and what each of the player's actions changes.
import { simulate } from "../sim/engine";
import { SYNC, copyRegions, regionId, rtt } from "../sim/regions";
import type { Design } from "../types";
import { evidence } from "./evidence";
import { money, reached } from "./kit";
import { count, mistake, note, set } from "./machine";
import { AUTOMATIC, CONTINUOUS, QUAKE_PROBLEM, STORY, startingDesign } from "./quake";
import type { Facts, Finding, Incident, State } from "./types";

/** What the design gives you on the day. */
export interface QuakeFacts extends Facts {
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
}

export interface QuakeState {
  /** how the database Europe is using came to be there */
  data: "none" | "promoted" | "restored" | "original";
  fenced: boolean;
  servers: "none" | "partial" | "full";
  routed: boolean;
}

function facts(design: Design): QuakeFacts {
  const problem = QUAKE_PROBLEM;
  const home = regionId(problem.regions?.home);
  const at = (cfg: Record<string, unknown>) => regionId(cfg.region, home);
  const live = reached(design);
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

  return {
    ...money(design, problem),
    primaryLost,
    copy,
    sync: primary?.cfg.replication === SYNC,
    autoFailover: primary?.cfg.failover === AUTOMATIC,
    continuousBackups: primary?.cfg.backups === CONTINUOUS,
    euServers,
    euCapacity: euServers && simulate(failover, problem, quake).served >= 0.97,
    autoRouting: live.some((n) => n.blockId === "load_balancer" && at(n.cfg) === "eu" && n.cfg.healthChecks !== false),
  };
}

const lostSince = (seconds: number) => Math.round(seconds * STORY.ordersPerSec);
type S = State<QuakeState>;

export const quake: Incident<QuakeFacts, QuakeState> = {
  slug: "quake",
  problem: QUAKE_PROBLEM,
  startingDesign,
  briefing: {
    intro: `You have just joined Lantern Tickets, which sells event tickets to buyers in the US and Europe: about ${STORY.ordersPerSec} orders a second. You inherit a system somebody else built. You are on call.`,
    bullets: [
      "A load balancer, servers and the database, all in US East.",
      "A copy of the database in Europe, fed a little behind the primary.",
      "A backup every night.",
    ],
    lookAt: "Look at the design",
  },
  facts,
  initial: (f) => ({
    data: f.primaryLost ? "none" : "original",
    fenced: !f.primaryLost,
    servers: f.euServers ? (f.euCapacity ? "full" : "partial") : "none",
    routed: false,
  }),
  start(state, f) {
    let s: S = note(state, "Magnitude 7.1 earthquake. US East stops answering: power and network are gone.", "bad");
    if (f.autoRouting && f.euServers)
      s = note(
        set({ ...s, minute: 1 }, { routed: true }),
        "Health checks failed in US East, and buyers were sent to Europe automatically.",
        "good",
      );
    if (f.primaryLost && f.copy && f.autoFailover) {
      const lost = f.sync ? 0 : lostSince(STORY.lagSeconds);
      s = note(
        set({ ...s, lost, minute: 2 }, { data: "promoted", fenced: true }),
        `The Europe copy was promoted automatically and the old primary fenced off. ${lost ? `${count(lost)} recent orders had not reached it.` : "No orders were lost."}`,
        lost ? "info" : "good",
      );
    }
    return s;
  },
  actions: [
    { id: "status", label: "Post a status page update", detail: "Tell buyers what is happening.", minutes: 5 },
    { id: "rollback", label: "Roll back this morning's deploy", detail: "Put the previous build back.", minutes: 20 },
    { id: "promote", label: "Promote the Europe copy", detail: "Make the copy the primary, so it takes writes.", minutes: 10 },
    { id: "restore", label: "Restore a backup in Europe", detail: "Build a new database from the last backup.", minutes: 90 },
    { id: "fence", label: "Fence off the old primary", detail: "Stop US East taking writes if it comes back.", minutes: 5 },
    { id: "servers", label: "Start servers in Europe", detail: "Launch the application from its last image.", minutes: 30 },
    { id: "scale", label: "Add capacity in Europe", detail: "Grow the servers and database there to carry everyone.", minutes: 10 },
    { id: "repoint", label: "Point buyers at Europe", detail: "Change DNS so all traffic goes there.", minutes: 15 },
    { id: "reconcile", label: "Replay orders from payment records", detail: "Rebuild missing orders from the card provider.", minutes: 45 },
    {
      id: "wait",
      label: "Wait for US East to return",
      detail: "Change nothing until the region is back.",
      minutes: STORY.regionBackMinutes,
    },
    { id: "close", label: "Declare the incident over", detail: "Stop the clock and write the post-mortem.", minutes: 0 },
  ],
  blocked(id, s, f) {
    const v = s.v;
    switch (id) {
      case "promote":
        return !f.copy || !f.primaryLost ? "There is no copy to promote." : v.data !== "none" ? "Europe already has a primary." : undefined;
      case "restore":
        return f.primaryLost ? undefined : "The primary is fine.";
      case "fence":
        return v.fenced ? "Already fenced off." : undefined;
      case "servers":
        return v.servers === "none" ? undefined : "Servers already run in Europe.";
      case "scale":
        return v.servers === "partial"
          ? undefined
          : v.servers === "none"
            ? "Nothing runs in Europe yet."
            : "Europe can already carry everyone.";
      case "repoint":
        return v.routed ? "Buyers already reach Europe." : undefined;
      case "reconcile":
        return v.data === "none" ? "There is no database to put orders in." : s.lost === 0 ? "No orders are missing." : undefined;
      case "wait":
        return s.restoredAt !== undefined ? "Orders already work." : undefined;
      default:
        return undefined;
    }
  },
  apply(id, s, f) {
    switch (id) {
      case "status":
        return note(s, "Status page updated. Support calls slow down.", "good");
      case "rollback":
        return mistake(s, "The deploy was not the cause: rolling it back changed nothing and cost 20 minutes.");
      case "promote": {
        const lost = f.sync ? 0 : lostSince(STORY.lagSeconds);
        return note(
          set({ ...s, lost: s.lost + lost }, { data: "promoted" }),
          `The Europe copy is now the primary. ${lost ? `It was ${STORY.lagSeconds} seconds behind: ${count(lost)} orders are missing.` : "It had every order."}`,
          lost ? "info" : "good",
        );
      }
      case "restore": {
        const lost = lostSince(f.continuousBackups ? 300 : STORY.backupAgeHours * 3600);
        const restored = set({ ...s, lost }, { data: "restored" });
        return s.v.data === "promoted"
          ? mistake(restored, `The backup overwrote the good Europe copy. ${count(lost)} orders are now missing.`)
          : note(
              restored,
              `Database rebuilt from a backup ${f.continuousBackups ? "5 minutes" : `${STORY.backupAgeHours} hours`} old: ${count(lost)} orders are missing.`,
              "bad",
            );
      }
      case "fence":
        return note(set(s, { fenced: true }), "US East is fenced off: it cannot take writes when it comes back.", "good");
      case "servers":
        return note(set(s, { servers: "full" }), "Servers are running in Europe.", "good");
      case "scale":
        return note(set(s, { servers: "full" }), "Europe now has enough capacity for everyone.", "good");
      case "repoint": {
        const moved = set(s, { routed: true });
        return s.v.data === "none" || s.v.servers !== "full"
          ? mistake(moved, "Buyers were sent to Europe before it could serve them: payments were taken for orders that then failed.")
          : note(moved, "Buyers now reach Europe.", "good");
      }
      case "reconcile": {
        const back = Math.round(s.lost * 0.9);
        return note(
          { ...s, lost: s.lost - back },
          `${count(back)} orders rebuilt from payment records. ${count(s.lost - back)} cannot be matched.`,
          "good",
        );
      }
      case "wait":
        return note(
          set({ ...s, lost: 0 }, { data: "original", servers: "full", routed: true, fenced: true }),
          "US East is back. Its disks survived, so nothing was lost.",
        );
      case "close":
        return s.v.fenced
          ? s
          : mistake(
              s,
              "US East came back still believing it was the primary and took writes. The two databases now disagree about who owns which seats.",
            );
      default:
        return s;
    }
  },
  working: (v) => v.data !== "none" && v.servers === "full" && v.routed,
  plan: (f) => [f.copy ? "promote" : "restore", "fence", "servers", "scale", "repoint"],
  stats: (s) => [
    {
      label: "Database",
      value: { none: "No primary", restored: "Restored from backup", promoted: "Europe is primary", original: "Healthy" }[s.v.data],
      ok: s.v.data !== "none",
    },
    {
      label: "Europe servers",
      value: s.v.servers === "none" ? "None" : s.v.servers === "partial" ? "Not enough" : "Ready",
      ok: s.v.servers === "full",
    },
    { label: "Buyers", value: s.v.routed ? "Sent to Europe" : "Still sent to US East", ok: s.v.routed },
  ],
  evidence,
  findings(f) {
    const out: Finding[] = [];
    const add = (problem: string, fix: string) => out.push({ problem, fix });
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
    return out;
  },
  tradeoffs: (f) =>
    f.sync && f.copy
      ? [`Synchronous replication: every order waits about ${rtt("us", "eu")} ms longer while Europe confirms it, on every normal day.`]
      : [],
  lostLabel: "Orders lost for good",
  money: { perMinuteDown: 60 * STORY.ordersPerSec * STORY.dollarsPerOrder, perLost: STORY.dollarsPerOrder },
  lostLimits: { b: 1000, c: 10000 },
};

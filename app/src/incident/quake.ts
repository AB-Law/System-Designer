// "The quake in US East", as data: the company, the design the player inherits, and what they can read while it burns.
// Lantern Tickets is invented. The design is ordinary on purpose: a copy of the data in Europe, and not much else.
import { BLOCK_MAP, defaultCfg } from "../blocks";
import { SURVIVES_ZONE, autoIntent, autosize } from "../sim/sizing";
import type { Cfg, Design, DesignNode, Problem } from "../types";

export const QUAKE_ID = "incident_quake";
/** Problems that exist only for an incident: the canvas can open them, the problem lists leave them out. */
export const isIncidentProblem = (id: string): boolean => id.startsWith("incident_");

export const MANUAL = "Manual";
export const AUTOMATIC = "Automatic";
export const NIGHTLY = "Nightly";
export const CONTINUOUS = "Every 5 minutes";

const MIX = { us: 0.6, eu: 0.4 };

export const QUAKE_PROBLEM: Problem = {
  id: QUAKE_ID,
  title: "Incident: the quake in US East",
  difficulty: "medium",
  brief:
    "Lantern Tickets sells event tickets to buyers in the US and Europe. An earthquake can take the whole of US East away. Change the design so that losing it costs minutes, not hours, and as few orders as possible, then replay the quake.",
  constraints: [
    "About 2,000 requests a second, 100 of them new orders",
    "60% of buyers are in the US, 40% in Europe",
    "An order that was confirmed should not be lost",
    "Keep infrastructure under $12,000 a month",
  ],
  traffic: { users: 100000, reqPerUser: 0.02, writeShare: 0.05 },
  latencyTargetMs: 250,
  budget: 12000,
  regions: { home: "us" },
  capabilities: [
    { id: "browse", label: "Browse events", share: 1, work: 1, critical: true, writes: 0 },
    { id: "order", label: "Buy tickets", share: 0.05, work: 2, critical: true, writes: 1 },
  ],
  scenarios: [
    {
      id: "normal",
      title: "Regular day",
      description: "Buyers in the US and Europe.",
      trafficMultiplier: 1,
      regionMix: MIX,
      interviewQuestion: "Which parts of this would still exist if US East disappeared?",
    },
    {
      id: "quake",
      title: "US East is lost",
      description: "Every block in US East stops.",
      trafficMultiplier: 1,
      regionMix: MIX,
      failure: { target: { region: "us" }, mode: "down" },
      interviewQuestion: "Who notices first, and what has to happen before an order can be taken again?",
    },
  ],
  requirements: [
    { id: "r-normal", text: "A regular day is served in time", check: { type: "scenarioPass", scenario: "normal" } },
    { id: "r-quake", text: "Orders still work with US East gone", check: { type: "scenarioPass", scenario: "quake" } },
    { id: "r-budget", text: "Monthly cost stays within $12,000", check: { type: "budget" } },
  ],
  rubric: ["Servers and data exist in a second region, and moving to them needs as few human steps as possible."],
};

const node = (id: string, blockId: string, over: Cfg = {}, capabilities?: string[]): DesignNode => ({
  id,
  blockId,
  cfg: { ...defaultCfg(BLOCK_MAP[blockId]), ...autoIntent(blockId), ...over },
  responsibilities: [],
  capabilities,
});

/** What the player inherits. */
export function startingDesign(): Design {
  const zone = { survives: SURVIVES_ZONE };
  const link = (source: string, target: string) => ({ id: `e-${source}-${target}`, source, target, kind: "sync" as const });
  return autosize(
    {
      nodes: [
        node("user-q", "user", { users: QUAKE_PROBLEM.traffic.users, reqPerUser: QUAKE_PROBLEM.traffic.reqPerUser }),
        node("lb-q", "load_balancer", { ...zone, region: "US East" }),
        node("server-q", "server", { ...zone, region: "US East" }, ["browse", "order"]),
        node(
          "db-q",
          "database",
          { ...zone, region: "US East", replicaRegions: ["Europe"], replication: "Asynchronous", failover: MANUAL, backups: NIGHTLY },
          [],
        ),
      ],
      edges: [link("user-q", "lb-q"), link("lb-q", "server-q"), link("server-q", "db-q")],
    },
    QUAKE_PROBLEM,
  );
}

/** Where the canvas puts the inherited blocks. */
export const POSITIONS: Record<string, { x: number; y: number }> = {
  "user-q": { x: 60, y: 200 },
  "lb-q": { x: 270, y: 200 },
  "server-q": { x: 480, y: 200 },
  "db-q": { x: 690, y: 200 },
};

/** Figures the story is told in. */
export const STORY = {
  ordersPerSec: 100,
  /** how far the Europe copy was behind when the ground moved */
  lagSeconds: 40,
  /** hours since the nightly backup */
  backupAgeHours: 9,
  dollarsPerOrder: 2,
  /** how long until US East is back, for anyone who waits */
  regionBackMinutes: 360,
};

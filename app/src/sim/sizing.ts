// Intent-based sizing. The player says how much traffic a block must cope with and what it should survive; this turns that
// into the numbers the simulator reads (copies, shards, autoscaling). Only blocks marked `sizing: "auto"` are touched, so
// old saves, shared designs and reference designs keep the numbers they were written with.
import { BLOCK_MAP, modelOf } from "../blocks";
import type { Cfg, Design, DesignNode, Problem, Scenario } from "../types";
import { isAuto } from "./caps";
import { simulate } from "./engine";
import { copyRegions, regionId } from "./regions";

export const SIZES = [
  { id: "S", label: "Small", hint: "everyday traffic", headroom: 1 },
  { id: "M", label: "Medium", hint: "spikes of about 3x", headroom: 3 },
  { id: "L", label: "Large", hint: "spikes of about 12x", headroom: 12 },
] as const;
export type SizeId = (typeof SIZES)[number]["id"];

export const SURVIVES_NOTHING = "Nothing: one copy";
export const SURVIVES_ZONE = "A zone outage";
export const SURVIVES = [SURVIVES_NOTHING, SURVIVES_ZONE];

/** How full a block is allowed to run at the traffic it is sized for. */
const TARGET = 0.75;
const CACHE_HIT = 0.9;
/** Machine sizes to choose from, as shares of a block's default capacity. Largest first, so a tie takes fewer, bigger machines. */
const MACHINES = [1, 0.5, 0.25];
const COUNT_KEYS = ["replicas", "instances", "readReplicas", "partitions"];

/** The setting that says how many copies of a block run; undefined for blocks that are not sized (users, providers, storage). */
export function countKey(blockId: string): string | undefined {
  for (const sec of BLOCK_MAP[blockId]?.sections ?? [])
    for (const f of sec.fields) if (f.type === "number" && COUNT_KEYS.includes(f.key)) return f.key;
  return undefined;
}

/** The numeric settings sizing decides, which an auto-sized block does not ask the player for. */
export const SIZED_FIELDS = new Set(["capacity", "shards", "maxReplicas", "hitRatio", ...COUNT_KEYS]);

export { isAuto };
/** A change that names one of the sized numbers means the block's numbers are now chosen by hand. */
export const setsNumbers = (settings: Cfg): boolean => Object.keys(settings).some((k) => SIZED_FIELDS.has(k));

/** The intent a new block starts with: cheapest, and surviving nothing, so redundancy is a choice the player makes. */
export function autoIntent(blockId: string): Cfg {
  return countKey(blockId) ? { sizing: "auto", size: "S", survives: SURVIVES_NOTHING } : {};
}

/** Traffic that reaches one block, in work units (writes counted apart, for stores). */
interface Demand {
  total: number;
  writes: number;
}

const maxOf = (blockId: string, key: string): number => {
  for (const sec of BLOCK_MAP[blockId].sections) for (const f of sec.fields) if (f.type === "number" && f.key === key) return f.max ?? 1;
  return 1;
};

/** The same design with every auto block as large as it can be, so the probe measures demand and nothing is dropped on the way. */
function unlimited(design: Design): Design {
  return {
    ...design,
    nodes: design.nodes.map((n) => {
      const key = countKey(n.blockId);
      if (!key || !isAuto(n.cfg)) return n;
      const shards = n.blockId === "database" || n.blockId === "geo_index" || n.blockId === "search_index" ? { shards: 64 } : {};
      return { ...n, cfg: { ...n.cfg, ...shards, [key]: maxOf(n.blockId, key), autoscale: false } };
    }),
  };
}

/** What each block must carry at a given headroom: the worst of the problem's traffic shapes that fit inside it. */
function demandAt(design: Design, problem: Problem, headroom: number): Map<string, Demand> {
  const base: Scenario = { id: "__size", title: "", description: "", trafficMultiplier: headroom, interviewQuestion: "" };
  const shapes: Scenario[] = [base];
  for (const s of problem.scenarios) {
    if (s.trafficMultiplier > headroom) continue;
    // a celebrity posting is a spike too, so only blocks sized for spikes plan for it
    const capabilityLoad = headroom > 1 ? s.capabilityLoad : undefined;
    if (s.regionMix || capabilityLoad) shapes.push({ ...base, regionMix: s.regionMix, capabilityLoad });
  }
  const probe = unlimited(design);
  const out = new Map<string, Demand>();
  for (const shape of shapes) {
    const result = simulate(probe, problem, shape);
    for (const n of probe.nodes) {
      const r = result.nodes[n.id];
      if (!r || !isAuto(n.cfg) || !countKey(n.blockId)) continue;
      const cap = modelOf(n.blockId, n.cfg, problem.traffic.writeShare).capacity;
      // background jobs do not show up in `incoming`, only in how busy the block is
      const busy = n.blockId === "database" ? 0 : r.utilization * cap;
      const total = Math.max(r.incoming * r.work, Number.isFinite(busy) ? busy : 0);
      const had = out.get(n.id) ?? { total: 0, writes: 0 };
      out.set(n.id, { total: Math.max(had.total, total), writes: Math.max(had.writes, r.incomingWrites ?? 0) });
    }
  }
  return out;
}

const copies = (demand: number, each: number): number => Math.max(1, Math.ceil(demand / Math.max(1, each * TARGET)));

/** The numbers for one block at one level of demand. */
function numbersFor(node: DesignNode, problem: Problem, demand: Demand): Cfg {
  const { blockId, cfg } = node;
  const key = countKey(blockId)!;
  const w = problem.traffic.writeShare;
  const zone = cfg.survives === SURVIVES_ZONE;
  // one spare copy, so losing a zone still leaves enough
  const withSpare = (n: number) => (zone ? n + 1 : n);

  if (blockId === "database" || blockId === "geo_index") {
    const one = modelOf(blockId, { ...cfg, [key]: blockId === "database" ? 0 : 1, shards: 1, replicaRegions: [] }, w);
    const reads = Math.max(0, demand.total - demand.writes);
    // writes go to one primary per shard, so shards are what carry them; keep half of each primary free for reads
    const shards = Math.max(1, Math.ceil(demand.writes / Math.max(1, one.writeCapacity! * 0.5)));
    const room = Math.max(0.1, TARGET - demand.writes / Math.max(1, one.writeCapacity! * shards));
    const nodes = Math.max(1, Math.ceil(reads / Math.max(1, one.readCapacity! * shards * room)));
    if (blockId === "geo_index") return { shards, replicas: withSpare(nodes) };
    const remote = copyRegions(cfg, regionId(cfg.region, regionId(problem.regions?.home))).length;
    return { shards, readReplicas: Math.max(zone ? 1 : 0, nodes - 1 - remote) };
  }

  const each = modelOf(blockId, { ...cfg, [key]: 1, shards: 1, autoscale: false }, w).capacity;
  const need = withSpare(copies(demand.total, each));
  if (blockId === "search_index") {
    const shards = Math.max(1, Math.ceil(need / maxOf(blockId, key)));
    return { shards, replicas: Math.ceil(need / shards) };
  }
  return { [key]: need };
}

/** Fill in the numbers of every auto-sized block. Returns the same object when nothing changes. */
export function autosize(design: Design, problem: Problem): Design {
  const auto = design.nodes.filter((n) => isAuto(n.cfg) && countKey(n.blockId));
  if (!auto.length) return design;
  const probes = new Map<number, Map<string, Demand>>();
  const at = (headroom: number) => {
    const hit = probes.get(headroom) ?? demandAt(design, problem, headroom);
    probes.set(headroom, hit);
    return hit;
  };
  let changed = false;
  const nodes = design.nodes.map((n) => {
    if (!auto.includes(n)) return n;
    const size = SIZES.find((s) => s.id === n.cfg.size) ?? SIZES[0];
    const none: Demand = { total: 0, writes: 0 };
    const hasAutoscale = BLOCK_MAP[n.blockId].sections.some((s) => s.id === "autoscale");
    const scaling = hasAutoscale && !!n.cfg.autoscale;
    const base = defaultOf(n.blockId, "capacity")!;
    const fixed: Cfg = n.blockId === "cache" ? { hitRatio: CACHE_HIT } : {};
    // machine size is one more number to work out: take whichever carries the load for the least money
    const options = MACHINES.map((share) => {
      const node = { ...n, cfg: { ...n.cfg, ...fixed, capacity: Math.round(base * share) } };
      // with autoscaling on, run enough for everyday traffic and let it grow to cover the biggest spike
      let next: Cfg = numbersFor(node, problem, at(scaling ? 1 : size.headroom).get(n.id) ?? none);
      if (scaling) {
        const top = numbersFor(node, problem, at(SIZES[2].headroom).get(n.id) ?? none);
        next = { ...next, maxReplicas: Math.max(next.replicas, top.replicas) };
      }
      next = { ...next, ...fixed, capacity: node.cfg.capacity };
      return { next, cost: modelOf(n.blockId, { ...node.cfg, ...next }, problem.traffic.writeShare).cost };
    });
    const { next } = options.reduce((best, o) => (o.cost < best.cost ? o : best));
    if (Object.entries(next).every(([k, v]) => n.cfg[k] === v)) return n;
    changed = true;
    return { ...n, cfg: { ...n.cfg, ...next } };
  });
  return changed ? { ...design, nodes } : design;
}

function defaultOf(blockId: string, key: string): number | undefined {
  for (const sec of BLOCK_MAP[blockId].sections) for (const f of sec.fields) if (f.type === "number" && f.key === key) return f.default;
  return undefined;
}

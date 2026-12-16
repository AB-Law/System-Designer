// Shared by the incident files: building the inherited design, and asking questions about the player's.
import { BLOCK_MAP, defaultCfg } from "../blocks";
import { analyze } from "../sim/analyze";
import { autoIntent, autosize } from "../sim/sizing";
import type { Cfg, Design, DesignNode, Problem } from "../types";
import type { Facts } from "./types";

export const node = (id: string, blockId: string, over: Cfg = {}, capabilities?: string[]): DesignNode => ({
  id,
  blockId,
  cfg: { ...defaultCfg(BLOCK_MAP[blockId]), ...autoIntent(blockId), ...over },
  responsibilities: [],
  capabilities,
});

export const userNode = (problem: Problem): DesignNode =>
  node("user", "user", { users: problem.traffic.users, reqPerUser: problem.traffic.reqPerUser });

export const link = (source: string, target: string, kind: "sync" | "async" = "sync") => ({
  id: `e-${source}-${target}`,
  source,
  target,
  kind,
});

export const sized = (design: Design, problem: Problem): Design => autosize(design, problem);

/** The blocks traffic can reach: one left lying on the canvas protects nothing. */
export function reached(design: Design): DesignNode[] {
  const seen = new Set<string>();
  const queue = design.nodes.filter((n) => n.blockId === "user").map((n) => n.id);
  while (queue.length) {
    const id = queue.pop()!;
    for (const e of design.edges)
      if (e.source === id && !seen.has(e.target)) {
        seen.add(e.target);
        queue.push(e.target);
      }
  }
  return design.nodes.filter((n) => seen.has(n.id));
}

export const money = (design: Design, problem: Problem): Facts => ({
  monthlyCost: analyze(design, problem).cost,
  budget: problem.budget,
});

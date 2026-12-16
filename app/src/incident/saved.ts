// What the browser keeps for an incident: the canvas the player redesigned, and how past runs went.
import { lsGet, lsSet } from "../api";
import { localDesign } from "../cloud/sync";
import { edgeProps, toDesign } from "../store/canvas";
import { fromDoc } from "../store/persist";
import type { RFEdge, RFNode } from "../store/types";
import type { Design } from "../types";
import type { Report } from "./machine";
import { POSITIONS, QUAKE_ID, startingDesign } from "./quake";

/** The inherited design as canvas blocks. */
export function startingSnapshot(): { nodes: RFNode[]; edges: RFEdge[] } {
  const d = startingDesign();
  return {
    nodes: d.nodes.map((n) => ({
      id: n.id,
      type: "block",
      position: POSITIONS[n.id] ?? { x: 60, y: 200 },
      data: { blockId: n.blockId, cfg: n.cfg, responsibilities: n.responsibilities, capabilities: n.capabilities },
    })),
    edges: d.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ...edgeProps(e.kind) }) as RFEdge),
  };
}

/** The player's redesign, if they have changed anything from what they inherited. */
export function redesign(): Design | undefined {
  const doc = localDesign(QUAKE_ID).doc;
  if (!doc) return undefined;
  const { nodes, edges } = fromDoc(doc);
  const mine = toDesign(nodes, edges);
  return JSON.stringify(mine) === JSON.stringify(startingDesign()) ? undefined : mine;
}

export interface PastRun {
  at: number;
  redesigned: boolean;
  minutesDown: number;
  lostOrders: number;
  grade: Report["grade"];
  monthlyCost: number;
}

const KEY = "dc:incident:quake";
export const pastRuns = (): PastRun[] => lsGet<PastRun[]>(KEY, []);
export function saveRun(run: PastRun): PastRun[] {
  const all = [...pastRuns(), run].slice(-10);
  lsSet(KEY, all);
  return all;
}

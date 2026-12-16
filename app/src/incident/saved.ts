// An incident's design on the canvas: the inherited one laid out, and the player's redesign of it.
import { localDesign } from "../cloud/sync";
import { edgeProps, toDesign } from "../store/canvas";
import { fromDoc } from "../store/persist";
import type { RFEdge, RFNode } from "../store/types";
import type { Design } from "../types";

/** Left to right by how far each block is from the users; blocks at the same distance are stacked. */
function layout(design: Design): Map<string, { x: number; y: number }> {
  const depth = new Map(design.nodes.filter((n) => n.blockId === "user").map((n) => [n.id, 0]));
  const queue = [...depth.keys()];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of design.edges)
      if (e.source === id && !depth.has(e.target)) {
        depth.set(e.target, depth.get(id)! + 1);
        queue.push(e.target);
      }
  }
  const used = new Map<number, number>();
  return new Map(
    design.nodes.map((n) => {
      const column = depth.get(n.id) ?? 0;
      const row = used.get(column) ?? 0;
      used.set(column, row + 1);
      return [n.id, { x: 60 + column * 210, y: 200 + row * 150 }];
    }),
  );
}

/** The inherited design as canvas blocks. */
export function startingSnapshot(d: Design): { nodes: RFNode[]; edges: RFEdge[] } {
  const at = layout(d);
  return {
    nodes: d.nodes.map((n) => ({
      id: n.id,
      type: "block",
      position: at.get(n.id)!,
      data: { blockId: n.blockId, cfg: n.cfg, responsibilities: n.responsibilities, capabilities: n.capabilities },
    })),
    edges: d.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, ...edgeProps(e.kind) }) as RFEdge),
  };
}

/** The player's redesign, if they have changed anything from what they inherited. */
export function redesign(problemId: string, inherited: Design): Design | undefined {
  const doc = localDesign(problemId).doc;
  if (!doc) return undefined;
  const { nodes, edges } = fromDoc(doc);
  const mine = toDesign(nodes, edges);
  // compare what laying it out and saving it would have produced, not the raw objects
  const start = startingSnapshot(inherited);
  return JSON.stringify(mine) === JSON.stringify(toDesign(start.nodes, start.edges)) ? undefined : mine;
}

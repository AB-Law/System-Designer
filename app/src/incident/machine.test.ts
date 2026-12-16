import { describe, expect, it } from "vitest";
import { autoIntent, autosize } from "../sim/sizing";
import { SYNC } from "../sim/regions";
import { analyze } from "../sim/analyze";
import type { Cfg, Design } from "../types";
import { ACTIONS, act, bestPlan, blocked, facts, report, start, type ActionId } from "./machine";
import { AUTOMATIC, QUAKE_PROBLEM, startingDesign } from "./quake";

const run = (design: Design, ids: ActionId[]) => {
  const f = facts(design, QUAKE_PROBLEM);
  const state = ids.reduce((s, id) => act(s, id, f), start(f));
  return { f, state, report: report(state, f) };
};

/** The starting design with a standby region, the way a good redesign looks. */
function ready(db: Cfg = {}): Design {
  const d = startingDesign();
  const lb = d.nodes.find((n) => n.id === "lb-q")!;
  const server = d.nodes.find((n) => n.id === "server-q")!;
  const link = (source: string, target: string) => ({ id: `e-${source}-${target}`, source, target, kind: "sync" as const });
  return autosize(
    {
      nodes: [
        ...d.nodes.map((n) => (n.id === "db-q" ? { ...n, cfg: { ...n.cfg, size: "M", ...db } } : n)),
        { ...lb, id: "lb-eu", cfg: { ...lb.cfg, ...autoIntent("load_balancer"), survives: lb.cfg.survives, region: "Europe" } },
        { ...server, id: "server-eu", cfg: { ...server.cfg, region: "Europe", size: "M" } },
      ],
      edges: [...d.edges, link("user-q", "lb-eu"), link("lb-eu", "server-eu"), link("server-eu", "db-q")],
    },
    QUAKE_PROBLEM,
  );
}

describe("the quake, with the inherited design", () => {
  const good: ActionId[] = ["status", "promote", "fence", "servers", "repoint", "close"];

  it("can be recovered in about an hour, losing the newest orders", () => {
    const r = run(startingDesign(), good);
    expect(r.state.closed).toBe(true);
    expect(r.report.minutesDown).toBe(65);
    expect(r.report.lostOrders).toBe(4000);
    expect(r.report.mistakes).toEqual([]);
    expect(r.report.findings.length).toBeGreaterThanOrEqual(3);
  });

  it("gets most lost orders back by replaying payment records", () => {
    expect(run(startingDesign(), [...good.slice(0, -1), "reconcile", "close"]).report.lostOrders).toBe(400);
  });

  it("punishes moving buyers before Europe can serve them", () => {
    const r = run(startingDesign(), ["repoint", "promote", "fence", "servers", "close"]);
    expect(r.report.mistakes[0]).toContain("before it could serve them");
  });

  it("punishes skipping the fence", () => {
    expect(run(startingDesign(), ["promote", "servers", "repoint", "close"]).report.mistakes[0]).toContain("still believing");
  });

  it("loses hours of orders when a backup overwrites the good copy", () => {
    const r = run(startingDesign(), ["promote", "restore"]);
    expect(r.state.lostOrders).toBeGreaterThan(1_000_000);
    expect(r.state.mistakes).toHaveLength(1);
  });

  it("loses no orders but hours when you wait", () => {
    const r = run(startingDesign(), ["wait", "close"]);
    expect(r.report.lostOrders).toBe(0);
    expect(r.report.minutesDown).toBe(360);
    expect(r.report.grade).toBe("D");
  });

  it("will not close while orders are failing", () => {
    const f = facts(startingDesign(), QUAKE_PROBLEM);
    expect(blocked("close", start(f), f)).toBeDefined();
  });

  it("knows its own quickest way back", () => {
    const f = facts(startingDesign(), QUAKE_PROBLEM);
    expect(bestPlan(f)).toEqual(["promote", "fence", "servers", "repoint"]);
    expect(ACTIONS.map((a) => a.id)).toEqual(expect.arrayContaining(bestPlan(f)));
  });
});

describe("the quake, after a redesign", () => {
  it("recovers by itself in minutes when failover and routing are automatic", () => {
    const r = run(ready({ failover: AUTOMATIC }), ["close"]);
    expect(r.f.euCapacity).toBe(true);
    expect(r.report.minutesDown).toBeLessThanOrEqual(5);
    expect(r.report.lostOrders).toBe(4000);
  });

  it("loses nothing when replication is synchronous", () => {
    const r = run(ready({ failover: AUTOMATIC, replication: SYNC }), ["close"]);
    expect(r.report.lostOrders).toBe(0);
    expect(r.report.grade).toBe("A");
    expect(r.report.findings).toEqual([]);
  });

  it("can be built within the budget, and passes on the canvas", () => {
    const result = analyze(ready({ failover: AUTOMATIC, replication: SYNC }), QUAKE_PROBLEM);
    expect(result.scenarios.map((s) => [s.scenarioId, s.pass])).toEqual([
      ["normal", true],
      ["quake", true],
    ]);
    expect(result.cost).toBeLessThanOrEqual(QUAKE_PROBLEM.budget!);
  });
});

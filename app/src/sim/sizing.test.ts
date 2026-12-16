import { describe, expect, it } from "vitest";
import { BLOCK_MAP, defaultCfg } from "../blocks";
import library from "../problems/library_management.json";
import shortener from "../problems/url_shortener.json";
import type { Cfg, Design, Problem } from "../types";
import { simulate } from "./engine";
import { SURVIVES_ZONE, autoIntent, autosize } from "./sizing";

const lib = library as unknown as Problem;
const url = shortener as unknown as Problem;

const mk = (id: string, blockId: string, over: Cfg = {}, caps?: string[]) => ({
  id,
  blockId,
  cfg: { ...defaultCfg(BLOCK_MAP[blockId]), ...autoIntent(blockId), ...over },
  responsibilities: [] as string[],
  capabilities: caps,
});
const e = (s: string, t: string) => ({ id: s + t, source: s, target: t, kind: "sync" as const });

const design = (problem: Problem, server: Cfg = {}, db: Cfg = {}): Design => ({
  nodes: [
    mk("u", "user", { users: problem.traffic.users, reqPerUser: problem.traffic.reqPerUser }),
    mk("s", "server", server, [problem.capabilities![0].id]),
    mk("db", "database", db),
  ],
  edges: [e("u", "s"), e("s", "db")],
});
const cfg = (d: Design, id: string) => d.nodes.find((n) => n.id === id)!.cfg;

describe("autosize", () => {
  it("adds copies until the block can carry its traffic", () => {
    const d = autosize(design(url), url);
    const s = cfg(d, "s");
    expect(s.replicas).toBeGreaterThan(1);
    const run = simulate(d, url, url.scenarios[0]);
    expect(run.nodes.s.utilization).toBeLessThanOrEqual(0.8);
    expect(run.nodes.db.utilization).toBeLessThanOrEqual(0.8);
  });

  it("builds more for a bigger size", () => {
    const small = cfg(autosize(design(url, { size: "S" }), url), "s").replicas;
    const large = cfg(autosize(design(url, { size: "L" }), url), "s").replicas;
    expect(large).toBeGreaterThan(small);
  });

  it("keeps a spare copy to survive a zone outage", () => {
    const one = autosize(design(lib), lib);
    const two = autosize(design(lib, { survives: SURVIVES_ZONE }, { survives: SURVIVES_ZONE }), lib);
    expect(cfg(two, "s").replicas).toBe(cfg(one, "s").replicas + 1);
    expect(cfg(two, "db").readReplicas).toBeGreaterThanOrEqual(1);
  });

  it("loses the database with its zone unless a spare was asked for", () => {
    const down = { ...lib.scenarios[0], failure: { target: { types: ["database"] }, mode: "down" as const } };
    // a load small enough for one machine: with more, the extra copies would be spares anyway
    const quiet = { ...lib, traffic: { ...lib.traffic, users: 1000 } };
    const one = autosize(design(quiet), quiet);
    const two = autosize(design(quiet, {}, { survives: SURVIVES_ZONE }), quiet);
    expect(cfg(one, "db").readReplicas).toBe(0);
    expect(simulate(one, quiet, down).nodes.db.down).toBe(true);
    expect(simulate(two, quiet, down).nodes.db.down).toBeFalsy();
  });

  it("lets autoscaling cover spikes while running the everyday number", () => {
    const fixed = cfg(autosize(design(url), url), "s");
    const scaling = cfg(autosize(design(url, { autoscale: true }), url), "s");
    expect(scaling.replicas).toBe(fixed.replicas);
    expect(scaling.maxReplicas).toBeGreaterThan(scaling.replicas);
  });

  it("is stable: sizing a sized design changes nothing", () => {
    const d = autosize(design(url, { survives: SURVIVES_ZONE }), url);
    expect(autosize(d, url)).toBe(d);
  });

  it("leaves blocks with their own numbers alone", () => {
    const d = design(url, { sizing: "custom", replicas: 3 }, { sizing: "custom" });
    expect(autosize(d, url)).toBe(d);
  });
});

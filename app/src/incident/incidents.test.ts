import { describe, expect, it } from "vitest";
import { BLOCK_MAP, defaultCfg } from "../blocks";
import { analyze } from "../sim/analyze";
import { autoIntent, autosize } from "../sim/sizing";
import type { Cfg, Design } from "../types";
import { SET_ASIDE, backlog } from "./backlog";
import { CANARY, deploy } from "./deploy";
import { hotshard } from "./hotshard";
import { INCIDENTS, incidentBySlug } from "./index";
import { INCIDENT_CARDS } from "./list";
import { act, bestPlan, report, start } from "./machine";
import { stampede } from "./stampede";
import type { Facts, Incident } from "./types";

type Any = Incident<Facts, object>;

const run = (incident: Any, design: Design, ids: string[]) => {
  const f = incident.facts(design);
  const state = ids.reduce((s, id) => act(incident, s, id, f), start(incident, f));
  return { f, state, report: report(incident, state, f) };
};

/** The inherited design with some blocks' settings changed, resized as the canvas would. */
function change(incident: Any, changes: Record<string, Cfg>): Design {
  const d = incident.startingDesign();
  const nodes = d.nodes.map((n) => (changes[n.id] ? { ...n, cfg: { ...n.cfg, ...changes[n.id] } } : n));
  return autosize({ ...d, nodes }, incident.problem);
}

/** The inherited design with a block put between two others. */
function between(incident: Any, blockId: string, source: string, target: string): Design {
  const d = incident.startingDesign();
  const link = (a: string, b: string) => ({ id: `e-${a}-${b}`, source: a, target: b, kind: "sync" as const });
  const added = { id: blockId, blockId, cfg: { ...defaultCfg(BLOCK_MAP[blockId]), ...autoIntent(blockId) }, responsibilities: [] };
  return autosize(
    {
      nodes: [...d.nodes, added],
      edges: [...d.edges.filter((e) => !(e.source === source && e.target === target)), link(source, blockId), link(blockId, target)],
    },
    incident.problem,
  );
}

const FIXED: Record<string, () => Design> = {
  stampede: () => change(incidentBySlug("stampede"), { cache: { requestCoalescing: true }, db: { size: "M" } }),
  deploy: () => change(incidentBySlug("deploy"), { server: { releases: CANARY, idempotencyKeys: true } }),
  queue: () => change(incidentBySlug("queue"), { queue: { deadLetter: SET_ASIDE } }),
  hotshard: () => between(incidentBySlug("hotshard"), "rate_limiter", "user", "lb"),
};

const each = INCIDENTS.map((i) => [i.slug, i] as const);

describe("every incident", () => {
  it("has a card, and the card has an incident", () => {
    expect(INCIDENT_CARDS.map((c) => [c.slug, c.problemId])).toEqual(INCIDENTS.map((i) => [i.slug, i.problem.id]));
  });

  it.each(each)("%s: starts on a design that serves a regular day within budget", (_, incident) => {
    const result = analyze(incident.startingDesign(), incident.problem);
    expect(result.scenarios[0].pass).toBe(true);
    expect(result.cost).toBeLessThanOrEqual(incident.problem.budget!);
  });

  it.each(each)("%s: hurts, and can be recovered by following the plan", (_, incident) => {
    const f = incident.facts(incident.startingDesign());
    expect(start(incident, f).restoredAt).toBeUndefined();
    const r = run(incident, incident.startingDesign(), [...bestPlan(incident, f), "close"]);
    expect(r.state.closed).toBe(true);
    expect(r.state.mistakes).toEqual([]);
    expect(r.report.grade).not.toBe("A");
    expect(r.report.findings.length).toBeGreaterThan(0);
  });

  it.each(Object.keys(FIXED))("%s: a redesign earns an A within budget", (slug) => {
    const incident = incidentBySlug(slug);
    const design = FIXED[slug]();
    const r = run(incident, design, ["close"]);
    expect(r.state.closed).toBe(true);
    expect(r.report.grade).toBe("A");
    expect(r.report.findings).toEqual([]);
    const result = analyze(design, incident.problem);
    expect(result.scenarios.map((s) => s.pass)).not.toContain(false);
    expect(result.cost).toBeLessThanOrEqual(incident.problem.budget!);
  });
});

describe("responses that make it worse", () => {
  it.each([
    [stampede.slug, "restart"],
    [stampede.slug, "warm"],
    [deploy.slug, "restoredb"],
    [backlog.slug, "workers"],
    [backlog.slug, "purge"],
    [hotshard.slug, "shards"],
  ])("%s: %s", (slug, id) => {
    const incident = incidentBySlug(slug);
    expect(run(incident, incident.startingDesign(), [id]).state.mistakes).toHaveLength(1);
  });

  it("charges more shoppers the longer a broken checkout stays open", () => {
    const incident = incidentBySlug("deploy");
    const d = incident.startingDesign();
    expect(run(incident, d, ["rollback"]).state.lost).toBeGreaterThan(run(incident, d, ["pause", "rollback"]).state.lost);
  });
});

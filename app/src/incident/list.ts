// The little the rest of the app needs to know about incidents, without loading them.
import type { Cfg } from "../types";

export const INCIDENT_CARDS = [
  {
    slug: "quake",
    problemId: "incident_quake",
    title: "The quake in US East",
    blurb: "The region holding your database is gone. Get orders flowing again.",
  },
  {
    slug: "stampede",
    problemId: "incident_stampede",
    title: "The cache came back empty",
    blurb: "Every read is suddenly hitting a database that was never meant to take them.",
  },
  {
    slug: "deploy",
    problemId: "incident_deploy",
    title: "The Friday deploy",
    blurb: "A new build charges cards and loses the order. Shoppers keep tapping Pay.",
  },
  {
    slug: "queue",
    problemId: "incident_queue",
    title: "The message that would not die",
    blurb: "One bad message is crashing every worker that picks it up.",
  },
  {
    slug: "hotshard",
    problemId: "incident_hotshard",
    title: "One shard on fire",
    blurb: "A huge tour goes on sale, and all of it lands on one database shard.",
  },
] as const;

/** Problems that exist only for an incident: the canvas can open them, the problem lists leave them out. */
export const isIncidentProblem = (id: string): boolean => id.startsWith("incident_");

/** Settings that only matter when things break, asked for on that incident's canvas. */
export interface IncidentSetting {
  problemId: string;
  blockId: string;
  key: string;
  label: string;
  options: { value: string; label: string }[];
  /** only asked when the block has something to apply it to */
  showIf?: (cfg: Cfg) => boolean;
}

const same = (...values: string[]) => values.map((value) => ({ value, label: value }));

export const INCIDENT_SETTINGS: IncidentSetting[] = [
  {
    problemId: "incident_quake",
    blockId: "database",
    key: "failover",
    label: "If the primary is lost, promote a copy",
    options: [
      { value: "Manual", label: "By hand" },
      { value: "Automatic", label: "Automatically" },
    ],
    showIf: (cfg) => Array.isArray(cfg.replicaRegions) && cfg.replicaRegions.length > 0,
  },
  { problemId: "incident_quake", blockId: "database", key: "backups", label: "Backups", options: same("Nightly", "Every 5 minutes") },
  {
    problemId: "incident_deploy",
    blockId: "server",
    key: "releases",
    label: "A release goes out",
    options: same("To every server at once", "To 5% of servers first"),
  },
  {
    problemId: "incident_deploy",
    blockId: "server",
    key: "rollback",
    label: "To go back a version",
    options: same("Rebuild it from source", "Keep the last build ready"),
  },
  {
    problemId: "incident_queue",
    blockId: "queue",
    key: "deadLetter",
    label: "A message that keeps failing",
    options: same("Retry forever", "Set it aside after 3 tries"),
  },
  { problemId: "incident_hotshard", blockId: "database", key: "splitBy", label: "Split the data by", options: same("Event", "Seat") },
];

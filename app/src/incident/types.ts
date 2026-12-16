// What every incident is made of. The shared machine (machine.ts) runs any of them; each incident is one file of data and rules.
import type { Design, Problem } from "../types";

export interface Facts {
  monthlyCost: number;
  budget?: number;
}

export interface LogEntry {
  minute: number;
  text: string;
  tone: "info" | "good" | "bad";
}

export interface State<V = object> {
  minute: number;
  /** what was lost for good: orders, charges, messages. Each incident says which */
  lost: number;
  log: LogEntry[];
  taken: string[];
  /** things the player did that made it worse */
  mistakes: string[];
  /** minute at which the service worked again */
  restoredAt?: number;
  closed: boolean;
  /** the incident's own state */
  v: V;
}

export interface Action<F = Facts> {
  id: string;
  label: string;
  detail: string;
  /** some steps take longer when the design did not prepare for them */
  // written through a method so that actions for richer facts can sit in the same list
  minutes: number | { of(f: F): number }["of"];
}

export interface Panel {
  id: string;
  title: string;
  lines: string[];
}

export interface Stat {
  label: string;
  value: string;
  ok: boolean;
}

export interface Finding {
  problem: string;
  /** the design change that removes it */
  fix: string;
}

/** The last action of every incident: stop the clock. */
export const CLOSE = "close";

// written as methods so that an incident with its own facts and state can sit in one list with the others
export interface Incident<F extends Facts = Facts, V extends object = object> {
  slug: string;
  problem: Problem;
  startingDesign(): Design;
  briefing: { intro: string; bullets: string[]; lookAt: string };

  facts(design: Design): F;
  initial(f: F): V;
  /** the moment it begins: whatever the design does on its own happens here */
  start(s: State<V>, f: F): State<V>;
  actions: Action<F>[];
  /** why an action cannot be taken now; undefined when it can, even if it is a bad idea */
  blocked(id: string, s: State<V>, f: F): string | undefined;
  /** what an action does. The clock has already moved on by `minutes` */
  apply(id: string, s: State<V>, f: F, minutes: number): State<V>;
  working(v: V): boolean;
  /** the quickest road back: actions in the order to try them */
  plan(f: F): string[];

  stats(s: State<V>, f: F): Stat[];
  evidence(f: F, s: State<V>): Panel[];
  findings(f: F): Finding[];
  /** what the design pays, day to day, for its protection */
  tradeoffs?(f: F): string[];

  /** the label for `lost`, when this incident can lose anything */
  lostLabel?: string;
  money: { perMinuteDown: number; perLost: number };
  /** how much loss still allows a B or a C */
  lostLimits: { b: number; c: number };
}

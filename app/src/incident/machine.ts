// The incident as a pure state machine. The design decides what is already in place when it begins; the player's actions
// do the rest, each costing simulated minutes. Nothing here draws anything, and nothing here knows which incident it is.
import { CLOSE, type Action, type Facts, type Finding, type Incident, type State } from "./types";

export const note = <V>(s: State<V>, text: string, tone: "info" | "good" | "bad" = "info"): State<V> => ({
  ...s,
  log: [...s.log, { minute: s.minute, text, tone }],
});

export const mistake = <V>(s: State<V>, text: string): State<V> => note({ ...s, mistakes: [...s.mistakes, text] }, text, "bad");

export const set = <V>(s: State<V>, v: Partial<V>): State<V> => ({ ...s, v: { ...s.v, ...v } });

export const count = (n: number): string => Math.round(n).toLocaleString("en-US");

function mark<F extends Facts, V extends object>(incident: Incident<F, V>, s: State<V>): State<V> {
  if (s.restoredAt !== undefined || !incident.working(s.v)) return s;
  return note({ ...s, restoredAt: s.minute }, "The service is working again.", "good");
}

export function start<F extends Facts, V extends object>(incident: Incident<F, V>, f: F): State<V> {
  const s: State<V> = { minute: 0, lost: 0, log: [], taken: [], mistakes: [], closed: false, v: incident.initial(f) };
  return mark(incident, incident.start(s, f));
}

export const minutesOf = <F>(action: Action<F>, f: F): number =>
  typeof action.minutes === "function" ? action.minutes(f) : action.minutes;

export function blocked<F extends Facts, V extends object>(incident: Incident<F, V>, id: string, s: State<V>, f: F): string | undefined {
  if (s.closed) return "The incident is over.";
  if (s.taken.includes(id)) return "Already done.";
  if (id === CLOSE) return s.restoredAt === undefined ? "The service is still not working." : undefined;
  return incident.blocked(id, s, f);
}

export function act<F extends Facts, V extends object>(incident: Incident<F, V>, state: State<V>, id: string, f: F): State<V> {
  const action = incident.actions.find((a) => a.id === id);
  if (!action || blocked(incident, id, state, f)) return state;
  const minutes = minutesOf(action, f);
  const moved: State<V> = { ...state, minute: state.minute + minutes, taken: [...state.taken, id] };
  const s = incident.apply(id, id === CLOSE ? { ...moved, closed: true } : moved, f, minutes);
  return mark(incident, s);
}

/** The shortest road back with this design: only the steps it forces on a person. */
export function bestPlan<F extends Facts, V extends object>(incident: Incident<F, V>, f: F): string[] {
  let s = start(incident, f);
  const plan: string[] = [];
  for (const id of incident.plan(f)) {
    if (s.restoredAt !== undefined) break;
    if (blocked(incident, id, s, f)) continue;
    s = act(incident, s, id, f);
    plan.push(id);
  }
  return plan;
}

export interface Report {
  minutesDown: number;
  lost: number;
  dollars: number;
  grade: "A" | "B" | "C" | "D";
  /** the quickest this design could have recovered */
  bestMinutes: number;
  findings: Finding[];
  mistakes: string[];
  tradeoffs: string[];
}

const MISTAKE_DOLLARS = 20000;

export function report<F extends Facts, V extends object>(incident: Incident<F, V>, s: State<V>, f: F): Report {
  const minutesDown = s.restoredAt ?? s.minute;
  const { perMinuteDown, perLost } = incident.money;
  const { b, c } = incident.lostLimits;
  const grade =
    minutesDown <= 5 && s.lost === 0 && !s.mistakes.length
      ? "A"
      : minutesDown <= 30 && s.lost < b
        ? "B"
        : minutesDown <= 90 && s.lost < c
          ? "C"
          : "D";
  const best = bestPlan(incident, f).reduce((x, id) => act(incident, x, id, f), start(incident, f));
  return {
    minutesDown,
    lost: s.lost,
    dollars: Math.round(minutesDown * perMinuteDown + s.lost * perLost + s.mistakes.length * MISTAKE_DOLLARS),
    grade,
    bestMinutes: best.restoredAt ?? best.minute,
    findings: incident.findings(f),
    mistakes: s.mistakes,
    tradeoffs: incident.tradeoffs?.(f) ?? [],
  };
}

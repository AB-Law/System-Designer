// How past runs of each incident went, kept in the browser.
import { lsGet, lsSet } from "../api";
import type { Report } from "./machine";

export interface PastRun {
  at: number;
  redesigned: boolean;
  minutesDown: number;
  lost: number;
  grade: Report["grade"];
  monthlyCost: number;
}

const key = (slug: string) => `dc:incident:${slug}`;
export const pastRuns = (slug: string): PastRun[] => lsGet<PastRun[]>(key(slug), []);
export function saveRun(slug: string, run: PastRun): PastRun[] {
  const all = [...pastRuns(slug), run].slice(-10);
  lsSet(key(slug), all);
  return all;
}

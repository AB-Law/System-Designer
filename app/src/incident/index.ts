// Every incident. Loaded on demand: the home screen and the canvas only need list.ts.
import { backlog } from "./backlog";
import { deploy } from "./deploy";
import { hotshard } from "./hotshard";
import { quake } from "./quakeStory";
import { stampede } from "./stampede";
import type { Facts, Incident } from "./types";

export const INCIDENTS: Incident<Facts, object>[] = [quake, stampede, deploy, backlog, hotshard];

export const incidentBySlug = (slug: string): Incident<Facts, object> => INCIDENTS.find((i) => i.slug === slug) ?? INCIDENTS[0];
export const incidentByProblem = (id: string): Incident<Facts, object> | undefined => INCIDENTS.find((i) => i.problem.id === id);

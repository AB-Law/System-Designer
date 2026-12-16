// What the player can read during the quake. Some of it matters; some of it is the noise any real incident has.
import type { QuakeFacts, QuakeState } from "./quakeStory";
import type { Panel, State } from "./types";
import { STORY } from "./quake";

export function evidence(f: QuakeFacts, s: State<QuakeState>): Panel[] {
  return [
    {
      id: "alerts",
      title: "Alerts",
      lines: [
        "14:02:11  us-east  every health check failing",
        "14:02:19  checkout error rate 100% for buyers on US East",
        "14:02:40  on-call paged: you",
        "13:40:00  warning: TLS certificate expires in 23 days",
      ],
    },
    {
      id: "provider",
      title: "Cloud provider",
      lines: [
        "Earthquake near the US East data centres. Power and network lost in all zones.",
        "No firm estimate. Early guess: several hours.",
        "Disks are not believed to be damaged.",
      ],
    },
    {
      id: "database",
      title: "Database",
      lines: [
        "Primary (us-east): unreachable",
        !f.copy
          ? "No replica outside us-east"
          : f.sync
            ? "Replica (europe): healthy, synchronous, nothing outstanding"
            : `Replica (europe): healthy, last change applied ${STORY.lagSeconds} s before the outage`,
        `Writes before the outage: about ${STORY.ordersPerSec} orders a second`,
        f.continuousBackups ? "Backups: point-in-time, newest 5 minutes old" : `Backups: nightly, newest ${STORY.backupAgeHours} hours old`,
      ],
    },
    {
      id: "europe",
      title: "Europe",
      lines: [
        s.v.servers === "none"
          ? "No application servers running"
          : s.v.servers === "partial"
            ? "Servers running, sized for European buyers"
            : "Servers running",
        f.autoRouting ? "Load balancer in Europe with health checks" : "DNS sends every buyer to us-east",
      ],
    },
    {
      id: "deploys",
      title: "Deploys",
      lines: ["09:12  build 481: new wording in the confirmation email", "09:12 to 14:02  error rate normal"],
    },
  ];
}

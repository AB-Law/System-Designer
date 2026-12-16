import { useStore } from "../store";
import { INCIDENT_CARDS } from "./list";
import "./incident.css";

/** On the canvas, while redesigning for an incident: the way back to replay it. */
export function IncidentBar() {
  const problemId = useStore((s) => s.problemId);
  const openIncident = useStore((s) => s.openIncident);
  const card = INCIDENT_CARDS.find((c) => c.problemId === problemId);
  if (!card) return null;
  return (
    <div className="inc-bar">
      <span>Redesigning for: {card.title}</span>
      <button type="button" className="btn small primary" onClick={() => openIncident(card.slug)}>
        Replay it
      </button>
    </div>
  );
}

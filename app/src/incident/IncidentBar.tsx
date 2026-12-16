import { useStore } from "../store";
import { isIncidentProblem } from "./quake";
import "./incident.css";

/** On the canvas, while redesigning for an incident: the way back to replay it. */
export function IncidentBar() {
  const problemId = useStore((s) => s.problemId);
  const setView = useStore((s) => s.setView);
  if (!isIncidentProblem(problemId)) return null;
  return (
    <div className="inc-bar">
      <span>Redesigning for the quake.</span>
      <button type="button" className="btn small primary" onClick={() => setView("incident")}>
        Replay it
      </button>
    </div>
  );
}

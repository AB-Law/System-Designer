import { INCIDENT_SETTINGS } from "../../incident/list";
import { useStore } from "../../store";

/** Settings that only matter when things break, shown on the incident's own canvas. */
export function IncidentSettings({ nodeId }: { nodeId: string }) {
  const problemId = useStore((s) => s.problemId);
  const node = useStore((s) => s.nodes.find((n) => n.id === nodeId));
  const setCfg = useStore((s) => s.setCfg);
  if (!node) return null;
  const cfg = node.data.cfg;
  const asked = INCIDENT_SETTINGS.filter((s) => s.problemId === problemId && s.blockId === node.data.blockId && (s.showIf?.(cfg) ?? true));
  if (!asked.length) return null;

  return (
    <div className="sec region-ed">
      <div className="sec-h static">When things break</div>
      {asked.map((s) => (
        <div className="col" key={s.key}>
          <label htmlFor={`inc-${s.key}`}>{s.label}</label>
          <select id={`inc-${s.key}`} value={cfg[s.key] ?? s.options[0].value} onChange={(e) => setCfg(nodeId, s.key, e.target.value)}>
            {s.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      ))}
    </div>
  );
}

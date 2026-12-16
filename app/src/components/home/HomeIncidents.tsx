import { INCIDENT_CARDS } from "../../incident/list";
import { pastRuns } from "../../incident/runs";
import { useStore } from "../../store";

/** The incidents to play, with the best grade earned on each. */
export function HomeIncidents() {
  const openIncident = useStore((s) => s.openIncident);
  return (
    <section className="dh-incidents" data-rv aria-labelledby="dh-incidents-h">
      <h2 id="dh-incidents-h">Incidents</h2>
      <p>Something breaks. Get it working again, then design it out.</p>
      <ul>
        {INCIDENT_CARDS.map((c) => {
          const best = pastRuns(c.slug)
            .map((r) => r.grade)
            .sort()[0];
          return (
            <li key={c.slug}>
              <div>
                <b>{c.title}</b>
                <p>{c.blurb}</p>
              </div>
              {best && <span className="dh-label">Best grade {best}</span>}
              <button type="button" className="btn primary" aria-label={`Play ${c.title}`} onClick={() => openIncident(c.slug)}>
                Play
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

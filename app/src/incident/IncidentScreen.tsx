import { useMemo, useState } from "react";
import { money } from "../blocks";
import { useStore } from "../store";
import { incidentBySlug } from "./index";
import { INCIDENT_CARDS } from "./list";
import { act, blocked, count, minutesOf, report, start } from "./machine";
import { pastRuns, saveRun, type PastRun } from "./runs";
import { redesign } from "./saved";
import type { Facts, Incident, State } from "./types";
import "./incident.css";

type Any = Incident<Facts, object>;

export function IncidentScreen() {
  const slug = useStore((s) => s.incident);
  // keyed, so moving to another incident starts it fresh
  return <Play key={slug} incident={incidentBySlug(slug)} />;
}

/** One incident from start to post-mortem, on the inherited design or on the player's redesign of it. */
function Play({ incident }: { incident: Any }) {
  const redesignIncident = useStore((s) => s.redesignIncident);
  const setView = useStore((s) => s.setView);
  const mine = useMemo(() => redesign(incident.problem.id, incident.startingDesign()), [incident]);
  const [useMine, setUseMine] = useState(!!mine);
  const [run, setRun] = useState<{ f: Facts; s: State; redesigned: boolean } | null>(null);
  const [history, setHistory] = useState<PastRun[]>(() => pastRuns(incident.slug));
  const title = INCIDENT_CARDS.find((c) => c.slug === incident.slug)!.title;

  const begin = () => {
    const redesigned = useMine && !!mine;
    const f = incident.facts(redesigned ? mine : incident.startingDesign());
    setRun({ f, s: start(incident, f), redesigned });
    window.scrollTo(0, 0);
  };
  const take = (id: string) => {
    if (!run) return;
    const s = act(incident, run.s, id, run.f);
    setRun({ ...run, s });
    if (s.closed && !run.s.closed) {
      const r = report(incident, s, run.f);
      setHistory(
        saveRun(incident.slug, {
          at: Date.now(),
          redesigned: run.redesigned,
          minutesDown: r.minutesDown,
          lost: r.lost,
          grade: r.grade,
          monthlyCost: run.f.monthlyCost,
        }),
      );
      window.scrollTo(0, 0);
    }
  };

  return (
    <div className="inc">
      <div className="inc-in">
        <button type="button" className="link" onClick={() => setView("home")}>
          ‹ Problems
        </button>
        {!run ? (
          <>
            <h1>{title}</h1>
            <p>{incident.briefing.intro}</p>
            <ul className="bul">
              {incident.briefing.bullets.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <p className="muted">
              Every action costs simulated minutes, and every minute it stays broken costs money. Read before you act.
            </p>
            {mine && (
              <div className="inc-choice" role="radiogroup" aria-label="Which design">
                <label>
                  <input type="radio" checked={useMine} onChange={() => setUseMine(true)} /> Your redesign
                </label>
                <label>
                  <input type="radio" checked={!useMine} onChange={() => setUseMine(false)} /> The design you inherited
                </label>
              </div>
            )}
            <div className="inc-actions-row">
              <button type="button" className="btn primary lg" onClick={begin}>
                Start the incident
              </button>
              <button type="button" className="btn lg" onClick={() => void redesignIncident()}>
                {incident.briefing.lookAt}
              </button>
            </div>
          </>
        ) : run.s.closed ? (
          <PostMortem
            incident={incident}
            f={run.f}
            s={run.s}
            history={history}
            redesign={() => void redesignIncident()}
            again={() => {
              setRun(null);
              window.scrollTo(0, 0);
            }}
          />
        ) : (
          <Live incident={incident} f={run.f} s={run.s} take={take} />
        )}
      </div>
    </div>
  );
}

function Status({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className={"inc-stat " + (ok ? "ok" : "bad")}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function Live({ incident, f, s, take }: { incident: Any; f: Facts; s: State; take: (id: string) => void }) {
  const panels = incident.evidence(f, s);
  const [open, setOpen] = useState(panels[0].id);
  const panel = panels.find((x) => x.id === open)!;
  const up = s.restoredAt !== undefined;
  const cost = (s.restoredAt ?? s.minute) * incident.money.perMinuteDown;

  return (
    <>
      <h1>
        T+{s.minute} min <span className={"inc-pill " + (up ? "ok" : "bad")}>{up ? "Working again" : "Still broken"}</span>
      </h1>
      <div className="inc-stats">
        {incident.stats(s, f).map((x) => (
          <Status key={x.label} {...x} />
        ))}
        <Status label="Cost of the outage" value={money(cost)} ok={cost === 0} />
      </div>

      <div className="inc-cols">
        <section aria-label="What you can see">
          <h2>Investigate</h2>
          <div className="inc-tabs" role="group" aria-label="Sources">
            {panels.map((x) => (
              <button key={x.id} type="button" aria-pressed={x.id === open} onClick={() => setOpen(x.id)}>
                {x.title}
              </button>
            ))}
          </div>
          <pre className="inc-evidence">{panel.lines.join("\n")}</pre>
          <h2>Timeline</h2>
          <ol className="inc-log" aria-live="polite">
            {[...s.log].reverse().map((l, i) => (
              <li key={s.log.length - i} className={l.tone}>
                <span>T+{l.minute}</span> {l.text}
              </li>
            ))}
          </ol>
        </section>
        <section aria-label="What you can do">
          <h2>Act</h2>
          {incident.actions.map((a) => {
            const why = blocked(incident, a.id, s, f);
            const minutes = minutesOf(a, f);
            return (
              <button key={a.id} type="button" className="inc-action" disabled={!!why} onClick={() => take(a.id)}>
                <b>{a.label}</b>
                <em>{minutes ? `${minutes} min` : ""}</em>
                <small>{why ?? a.detail}</small>
              </button>
            );
          })}
        </section>
      </div>
    </>
  );
}

function PostMortem({
  incident,
  f,
  s,
  history,
  redesign,
  again,
}: {
  incident: Any;
  f: Facts;
  s: State;
  history: PastRun[];
  redesign: () => void;
  again: () => void;
}) {
  const r = report(incident, s, f);
  const before = history[history.length - 2];
  return (
    <>
      <h1>
        Post-mortem <span className={"inc-pill " + (r.grade === "A" || r.grade === "B" ? "ok" : "bad")}>Grade {r.grade}</span>
      </h1>
      <div className="inc-stats">
        <Status label="Broken for" value={`${r.minutesDown} min`} ok={r.minutesDown <= 5} />
        {incident.lostLabel && <Status label={incident.lostLabel} value={count(r.lost)} ok={r.lost === 0} />}
        <Status label="Cost of the incident" value={money(r.dollars)} ok={r.dollars === 0} />
        <Status
          label="Monthly infrastructure"
          value={`${money(f.monthlyCost)}${f.budget ? ` of ${money(f.budget)}` : ""}`}
          ok={!f.budget || f.monthlyCost <= f.budget}
        />
      </div>
      <p>
        With this design, the quickest road back takes <b>{r.bestMinutes} minutes</b>. You took {r.minutesDown}.
        {before && ` Last run: ${before.minutesDown} minutes.`}
      </p>

      {r.mistakes.length > 0 && (
        <>
          <h2>What went wrong in the response</h2>
          <ul className="bul">
            {r.mistakes.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </>
      )}
      <h2>What the design forced</h2>
      {r.findings.length === 0 ? (
        <p>Nothing: the design handled it by itself.</p>
      ) : (
        <ul className="inc-findings">
          {r.findings.map((x) => (
            <li key={x.problem}>
              <b>{x.problem}</b>
              <span>{x.fix}</span>
            </li>
          ))}
        </ul>
      )}
      {r.tradeoffs.length > 0 && (
        <>
          <h2>What the protection costs you</h2>
          <ul className="bul">
            {r.tradeoffs.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </>
      )}
      <h2>Timeline</h2>
      <ol className="inc-log">
        {s.log.map((l, i) => (
          <li key={i} className={l.tone}>
            <span>T+{l.minute}</span> {l.text}
          </li>
        ))}
      </ol>
      <div className="inc-actions-row">
        <button type="button" className="btn primary lg" onClick={redesign}>
          Redesign on the canvas
        </button>
        <button type="button" className="btn lg" onClick={again}>
          Play again
        </button>
      </div>
    </>
  );
}

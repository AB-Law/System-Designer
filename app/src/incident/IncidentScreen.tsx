import { useMemo, useState } from "react";
import { money } from "../blocks";
import { useStore } from "../store";
import { evidence } from "./evidence";
import { ACTIONS, act, blocked, facts, report, start, type ActionId, type Facts, type State } from "./machine";
import { QUAKE_PROBLEM, STORY, startingDesign } from "./quake";
import { pastRuns, redesign, saveRun, type PastRun } from "./saved";
import "./incident.css";

const count = (n: number) => Math.round(n).toLocaleString("en-US");

/** One incident from start to post-mortem, on the inherited design or on the player's redesign of it. */
export function IncidentScreen() {
  const redesignIncident = useStore((s) => s.redesignIncident);
  const setView = useStore((s) => s.setView);
  const mine = useMemo(redesign, []);
  const [useMine, setUseMine] = useState(!!mine);
  const [run, setRun] = useState<{ f: Facts; s: State; redesigned: boolean } | null>(null);
  const [history, setHistory] = useState<PastRun[]>(pastRuns);

  const begin = () => {
    const redesigned = useMine && !!mine;
    const f = facts(redesigned ? mine : startingDesign(), QUAKE_PROBLEM);
    setRun({ f, s: start(f), redesigned });
    window.scrollTo(0, 0);
  };
  const take = (id: ActionId) => {
    if (!run) return;
    const s = act(run.s, id, run.f);
    setRun({ ...run, s });
    if (s.closed && !run.s.closed) {
      const r = report(s, run.f);
      setHistory(
        saveRun({
          at: Date.now(),
          redesigned: run.redesigned,
          minutesDown: r.minutesDown,
          lostOrders: r.lostOrders,
          grade: r.grade,
          monthlyCost: run.f.monthlyCost,
        }),
      );
    }
  };

  return (
    <div className="inc">
      <div className="inc-in">
        <button type="button" className="link" onClick={() => setView("home")}>
          ‹ Problems
        </button>
        {!run ? (
          <Briefing hasMine={!!mine} useMine={useMine} setUseMine={setUseMine} begin={begin} redesign={() => void redesignIncident()} />
        ) : run.s.closed ? (
          <PostMortem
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
          <Live f={run.f} s={run.s} take={take} />
        )}
      </div>
    </div>
  );
}

function Briefing(p: { hasMine: boolean; useMine: boolean; setUseMine: (v: boolean) => void; begin: () => void; redesign: () => void }) {
  return (
    <>
      <h1>The quake in US East</h1>
      <p>
        You have just joined Lantern Tickets, which sells event tickets to buyers in the US and Europe: about {STORY.ordersPerSec} orders a
        second. You inherit a system somebody else built. You are on call.
      </p>
      <ul className="bul">
        <li>A load balancer, servers and the database, all in US East.</li>
        <li>A copy of the database in Europe, fed a little behind the primary.</li>
        <li>A backup every night.</li>
      </ul>
      <p className="muted">Every action costs simulated minutes, and every minute without orders costs money. Read before you act.</p>
      {p.hasMine && (
        <div className="inc-choice" role="radiogroup" aria-label="Which design">
          <label>
            <input type="radio" checked={p.useMine} onChange={() => p.setUseMine(true)} /> Your redesign
          </label>
          <label>
            <input type="radio" checked={!p.useMine} onChange={() => p.setUseMine(false)} /> The design you inherited
          </label>
        </div>
      )}
      <div className="inc-actions-row">
        <button type="button" className="btn primary lg" onClick={p.begin}>
          Start the incident
        </button>
        <button type="button" className="btn lg" onClick={p.redesign}>
          Look at the design
        </button>
      </div>
    </>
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

function Live({ f, s, take }: { f: Facts; s: State; take: (id: ActionId) => void }) {
  const panels = evidence(f, s);
  const [open, setOpen] = useState(panels[0].id);
  const panel = panels.find((x) => x.id === open)!;
  const up = s.restoredAt !== undefined;
  const lostDollars = (s.restoredAt ?? s.minute) * 60 * STORY.ordersPerSec * STORY.dollarsPerOrder;

  return (
    <>
      <h1>
        T+{s.minute} min <span className={"inc-pill " + (up ? "ok" : "bad")}>{up ? "Orders working" : "Orders failing"}</span>
      </h1>
      <div className="inc-stats">
        <Status
          label="Database"
          value={
            s.data === "none"
              ? "No primary"
              : s.data === "restored"
                ? "Restored from backup"
                : s.data === "promoted"
                  ? "Europe is primary"
                  : "Healthy"
          }
          ok={s.data !== "none"}
        />
        <Status
          label="Europe servers"
          value={s.servers === "none" ? "None" : s.servers === "partial" ? "Not enough" : "Ready"}
          ok={s.servers === "full"}
        />
        <Status label="Buyers" value={s.routed ? "Sent to Europe" : "Still sent to US East"} ok={s.routed} />
        <Status label="Sales lost" value={money(lostDollars)} ok={lostDollars === 0} />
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
          {ACTIONS.map((a) => {
            const why = blocked(a.id, s, f);
            return (
              <button key={a.id} type="button" className="inc-action" disabled={!!why} onClick={() => take(a.id)}>
                <b>{a.label}</b>
                <em>{a.minutes ? `${a.minutes} min` : ""}</em>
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
  f,
  s,
  history,
  redesign,
  again,
}: {
  f: Facts;
  s: State;
  history: PastRun[];
  redesign: () => void;
  again: () => void;
}) {
  const r = report(s, f);
  const before = history[history.length - 2];
  return (
    <>
      <h1>
        Post-mortem <span className={"inc-pill " + (r.grade === "A" || r.grade === "B" ? "ok" : "bad")}>Grade {r.grade}</span>
      </h1>
      <div className="inc-stats">
        <Status label="Orders down for" value={`${r.minutesDown} min`} ok={r.minutesDown <= 5} />
        <Status label="Orders lost for good" value={count(r.lostOrders)} ok={r.lostOrders === 0} />
        <Status label="Cost of the incident" value={money(r.dollars)} ok={r.dollars < 100000} />
        <Status
          label="Monthly infrastructure"
          value={`${money(f.monthlyCost)}${f.budget ? ` of ${money(f.budget)}` : ""}`}
          ok={!f.budget || f.monthlyCost <= f.budget}
        />
      </div>
      <p>
        With this design, the quickest road back takes <b>{r.bestMinutes} minutes</b>. You took {r.minutesDown}.
        {before && ` Last run: ${before.minutesDown} minutes down and ${count(before.lostOrders)} orders lost.`}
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
        <p>Nothing: the design handled the loss of a region by itself.</p>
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

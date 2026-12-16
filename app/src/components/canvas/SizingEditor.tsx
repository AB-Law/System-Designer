import { SIZES, SURVIVES, SURVIVES_NOTHING, countKey, isAuto } from "../../sim/sizing";
import { BLOCK_MAP } from "../../blocks";
import { useStore } from "../../store";

/** What the player decides about a block's scale: what it must cope with and survive. The counts follow from that. */
export function SizingEditor({ nodeId }: { nodeId: string }) {
  const node = useStore((s) => s.nodes.find((n) => n.id === nodeId));
  const setCfg = useStore((s) => s.setCfg);
  const key = node && countKey(node.data.blockId);
  if (!node || !key) return null;
  const cfg = node.data.cfg;

  if (!isAuto(cfg))
    return (
      <div className="sec sizing-ed">
        <div className="sec-h static">Sizing</div>
        <div className="col">
          <small className="muted">Custom: the numbers below were set by hand.</small>
          <button
            className="link"
            onClick={() => {
              setCfg(nodeId, "size", cfg.size ?? "S");
              setCfg(nodeId, "survives", cfg.survives ?? SURVIVES_NOTHING);
              setCfg(nodeId, "sizing", "auto");
            }}
          >
            Size it for me
          </button>
        </div>
      </div>
    );

  const scaling = !!cfg.autoscale && BLOCK_MAP[node.data.blockId].sections.some((s) => s.id === "autoscale");
  const count = Number(cfg[key] ?? 1) + (key === "readReplicas" ? 1 : 0);
  const shards = Number(cfg.shards ?? 1);
  return (
    <div className="sec sizing-ed">
      <div className="sec-h static">Sizing</div>
      <div className="col" data-field="size">
        <label htmlFor="sz-size">Built for</label>
        {scaling ? (
          <small className="muted">Autoscaling is on: it runs enough for everyday traffic and grows with spikes.</small>
        ) : (
          <select id="sz-size" value={cfg.size ?? "S"} onChange={(e) => setCfg(nodeId, "size", e.target.value)}>
            {SIZES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}: {s.hint}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="col" data-field="survives">
        <label htmlFor="sz-survives">Survives</label>
        <select id="sz-survives" value={cfg.survives ?? SURVIVES_NOTHING} onChange={(e) => setCfg(nodeId, "survives", e.target.value)}>
          {SURVIVES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <p className="foot-note">
        That works out to{" "}
        <b>
          {count} {count === 1 ? "copy" : "copies"}
          {shards > 1 ? ` in each of ${shards} shards` : ""}
          {scaling ? `, growing to ${Number(cfg.maxReplicas ?? count)}` : ""}
        </b>
        .
      </p>
      <button className="link" onClick={() => setCfg(nodeId, "sizing", "custom")}>
        Set the numbers myself
      </button>
    </div>
  );
}

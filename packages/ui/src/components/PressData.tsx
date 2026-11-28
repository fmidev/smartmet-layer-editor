// The data sources (producers) of a press product and whether the server has data for them, with the layers that
// use each: a page that fails with "No data available for producer ..." says which layers that is.

import { useEffect, useMemo, useState } from "react";
import { producerUses, type JsonValue } from "@smartmet-layer-editor/core";
import { api } from "../api";
import { Fold } from "./Fold";

interface ProducersDto { available: boolean; reason?: string; producers?: { name: string; aliases: string[]; files: number }[] }

/** The layers (qids, once each) that name the producer. */
const usersOf = (root: JsonValue | null | undefined, producer: string): string[] =>
  [...new Set((producerUses(root).find((p) => p.producer === producer)?.uses ?? []).map((u) => u.qid ?? "(the product's default)"))];

function Users({ qids, onPick }: { qids: string[]; onPick: (qid: string) => void }) {
  return <>{qids.map((q, i) => <span key={q}>{i > 0 && ", "}{q.startsWith("(") ? q : <button className="link" onClick={() => onPick(q)}>{q}</button>}</span>)}</>;
}

/** The producers of the product, each with its status on the server and its layers (a click selects one). */
export function DataSources({ root, failing, onPick }: { root: JsonValue | null | undefined;
  /** the producer the page fails for ("No data available for producer ..."): no data, whatever the list says */
  failing?: string | undefined;
  onPick: (qid: string) => void }) {
  const [dto, setDto] = useState<ProducersDto>();
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api<ProducersDto>("/api/smartmet/producers")).then((d) => { if (live && d) setDto(d); }, (e: unknown) => {
      if (live) setDto({ available: false, reason: e instanceof Error ? e.message : String(e) });
    });
    return () => { live = false; };
  }, []);
  const uses = useMemo(() => producerUses(root), [root]);
  if (uses.length === 0) return null;
  const known = dto?.available ? dto.producers ?? [] : undefined;
  const statusOf = (name: string): "data" | "no data" | "not listed" | undefined => {
    if (name === failing) return "no data";
    if (!known) return undefined;
    const p = known.find((x) => x.name === name || x.aliases.includes(name));
    return !p ? "not listed" : p.files > 0 ? "data" : "no data";
  };
  const missing = uses.filter((u) => statusOf(u.producer) === "no data").length;
  return (
    <Fold id="data-sources" className="press-data" defaultOpen={false}
      title={<>Data sources ({uses.length}{missing > 0 ? <>, <span className="press-data-missing">{missing} without data</span></> : ""})</>}>
      {dto && !dto.available && <p className="note">{dto.reason}</p>}
      <table>
        <tbody>
          {uses.map((u) => {
            const st = statusOf(u.producer);
            return (
              <tr key={u.producer} className={st === "no data" ? "missing" : undefined}>
                <th scope="row">{u.producer}</th>
                <td>{u.producer === failing ? "no data: the page fails for it" : st === "not listed" ? <span className="note" title="Observations or grid data are not in the querydata list">not in the querydata list</span> : st ?? ""}</td>
                <td><Users qids={[...new Set(u.uses.map((x) => x.qid ?? "(the product's default)"))]} onPick={onPick} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Fold>
  );
}

/** Under a page that failed for a producer: the layers using it. */
export function ProducerUsers({ root, problem, onPick }: { root: JsonValue | null | undefined; problem: string; onPick: (qid: string) => void }) {
  const producer = /producer '([^']+)'/.exec(problem)?.[1];
  if (!producer) return null;
  const qids = usersOf(root, producer);
  if (qids.length === 0) return null;
  return <p className="note">{producer} is used by <Users qids={qids} onPick={onPick} />.</p>;
}

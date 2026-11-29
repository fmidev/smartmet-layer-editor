// The settings of a WMS layer (or view) as a form: the documented settings of its layer type from the plugin
// reference, the common ones it sets, and on request all common ones. Every change is one JSON edit of the
// product file, saved at once. A layer from an include or a ref: copy is shown read-only.

import { Fragment, useEffect, useState } from "react";
import { wmsForm, type JsonEdit, type JsonValue } from "@smartmet-layer-editor/core";
import type { OutlineDto, ScaleBandDto, ScaleDto } from "@smartmet-layer-editor/server/dto";
import { fetchScale } from "../api";
import { formatRoute } from "../route";
import { saveBatch, scaleCopyPlan } from "../edit/session";
import { valueAt, type Notice } from "./LayerActions";
import { SettingField } from "./PressProperties";
import { EffectsGroup } from "./Effects";
import { useHelpTopic } from "../help/Help";

const STRUCTURAL = ["layer_type", "qid", "tag", "layers", "views", "attributes"];
type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The outline node of the innermost picked qid (from the map) that the outline has, if any. */
export function pickedNode(outline: OutlineDto[], qids: string[]): OutlineDto | undefined {
  const find = (ns: OutlineDto[], q: string): OutlineDto | undefined => {
    for (const n of ns) { if (n.qid === q) return n; const c = find(n.children, q); if (c) return c; }
    return undefined;
  };
  for (const q of qids) { const n = find(outline, q); if (n) return n; }
  return undefined;
}

export const nodeTitle = (n: OutlineDto): string =>
  n.kind === "view" ? `view ${Number(n.path[n.path.length - 1]) + 1}` : n.qid ?? n.tag ?? n.layerType ?? "layer";

export interface WmsSettingsProps {
  node: OutlineDto;
  file: string;
  hash: string | undefined;
  /** the product file's own tree (editable values) */
  root: JsonValue | undefined;
  /** the resolved tree (values of included layers) */
  resolved: JsonValue | undefined;
  /** the variant scope question of a product with variants: the edits to save, or undefined to cancel */
  beforeSave?: (edits: JsonEdit[]) => Promise<JsonEdit[] | undefined>;
  blocked?: string;
  /** the variant (layer index) of a product with variants */
  variant?: number;
  /** opens the colour scale editor of the layer (isobands and isolines) */
  onScale?: () => void;
  notify: (n: Notice) => void;
  onSaved: () => Promise<void> | void;
  onClose: () => void;
}

export function WmsSettings({ node, file, hash, root, resolved, beforeSave, blocked, variant, onScale, notify, onSaved, onClose }: WmsSettingsProps) {
  useHelpTopic("wms-settings");
  const [all, setAll] = useState(false);
  const editable = node.inFile && hash !== undefined && !blocked;
  const value = valueAt(node.inFile ? root : resolved, node.path);
  const name = nodeTitle(node);
  const title = node.kind === "view" ? name : `${name} (${node.layerType ?? "group"})`;
  const groups = wmsForm(node.kind === "view" ? undefined : node.layerType, value, all || node.kind === "view");
  const obj = isObj(value) ? value : {};
  const documented = new Set(groups.flatMap((g) => g.settings.map((d) => d.name)));
  const undocumented = Object.keys(obj).filter((k) => !documented.has(k) && !STRUCTURAL.includes(k));
  const readOnly = !node.inFile ? "Included from another file: edit it there." : blocked ?? (hash === undefined ? "The product file cannot be read." : undefined);
  const edit = async (edits: JsonEdit[], label: string, create?: { file: string; text: string }) => {
    if (!editable) return;
    const scoped = beforeSave ? await beforeSave(edits) : edits;
    if (!scoped || scoped.length === 0) return;
    const out = await saveBatch({ label, edits: [...(create ? [{ file: create.file, baseHash: "", create: create.text }] : []), { file, baseHash: hash, json: scoped }] });
    if (out.kind === "saved") { await onSaved(); return; }
    notify({ kind: "error", text: out.kind === "conflict" ? "The file changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
    if (out.kind === "conflict") await onSaved();
  };
  const onEdit = (e: JsonEdit[], l: string) => { void edit(e, l); };
  // A private copy of a shared scale: its files copied, the layer pointed at the copies, in one save.
  const copyScale = async (scale: ScaleDto) => {
    if (hash === undefined) return;
    const limits = scale.bands.map((b) => b.source.file).find((f) => f !== file);
    const plan = scaleCopyPlan(file, node.path, value, limits, scale.cssFile);
    if (!plan.ok) { notify({ kind: "error", text: plan.reason }); return; }
    const out = await saveBatch({ label: `Private copy of the scale of ${name}`, copies: plan.copies, edits: [{ file, baseHash: hash, json: plan.edits }] });
    if (out.kind === "saved") { notify({ kind: "note", text: `The scale of ${name} is now its own: ${plan.copies.map((c) => c.to).join(", ")}` }); await onSaved(); return; }
    notify({ kind: "error", text: out.kind === "conflict" ? "A file changed meanwhile, or the copy exists already." : out.kind === "refused" ? out.reason : out.message });
  };
  // A value set inside an object not yet in the file creates the object.
  const setValue = (name: string, v: JsonValue | undefined) => {
    if (v === undefined) { if (Object.hasOwn(obj, name)) onEdit([{ op: "remove", path: [...node.path, name] }], `Remove ${name}`); return; }
    onEdit([isObj(value) ? { op: "set", path: [...node.path, name], value: v } : { op: "set", path: node.path, value: { [name]: v } }], `Set ${name}`);
  };
  const attrs = isObj(obj.attributes) ? obj.attributes : undefined;
  const fx = ["filter", "mask", "clip-path", "paint-order"].filter((k) => attrs !== undefined && Object.hasOwn(attrs, k)).length;
  const effects = (
    <details className="wms-group" open={fx > 0}>
      <summary title="Filters such as halos, outlines, text boxes, shadows and road casings; stroked text; masks and clip paths"><span>Effects</span>{fx > 0 && <span className="note"> ({fx} set)</span>}</summary>
      <p className="note wms-group-doc">Filters such as halos, outlines, text boxes, shadows and road casings; stroked text; masks and clip paths. They are attributes of the layer.</p>
      <EffectsGroup product={file} layerType={node.kind === "view" ? undefined : node.layerType} attributes={obj.attributes} path={node.path} root={resolved ?? root} {...(node.inFile ? { fileRoot: root } : {})}
        disabled={!editable} onEdit={(e, l, c) => { void edit(e, l, c); }} />
    </details>
  );
  return (
    <div className="wms-settings">
      <div className="wms-settings-bar">
        {node.kind !== "view" && <label title="Also the settings common to every layer (inherited from the view and product when not set here)">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All settings
        </label>}
        <button className="link" aria-label="Close settings" onClick={onClose}>close</button>
      </div>
      <section className="press-props" aria-label={`Properties of ${title}`} key={node.path.join("/")}>
        <h3>{title}</h3>
        {readOnly && <p className="note">{readOnly}</p>}
        {groups.map((g) => {
          const n = g.settings.filter((d) => Object.hasOwn(obj, d.name)).length;
          return (
            <Fragment key={g.id}>
            <details className="wms-group" open={g.open}>
              <summary title={g.doc}><span>{g.title}</span>{n > 0 && <span className="note"> ({n} set)</span>}</summary>
              <p className="note wms-group-doc">{g.doc}</p>
              {g.id === "limits" && onScale && <ScaleSample product={file} layer={node.path} {...(variant !== undefined ? { variant } : {})} hash={hash} onScale={onScale}
                {...(editable && variant === undefined ? { copy: (from: ScaleDto) => { void copyScale(from); } } : {})} />}
              <dl className="press-fields">
                {g.settings.map((d) => <SettingField key={d.name} doc={d} value={obj[d.name]} path={[...node.path, d.name]} disabled={!editable}
                  set={(v) => setValue(d.name, v)} onEdit={onEdit} />)}
              </dl>
            </details>
            {g.id === "style" && effects}
            </Fragment>
          );
        })}
        {undocumented.length > 0 && (
          <details className="wms-group" open>
            <summary title="Keys the plugin reference does not document for this layer type"><span className="warn">Not documented here</span> <span className="note">({undocumented.length})</span></summary>
            <dl className="press-fields">
              {undocumented.map((k) => <SettingField key={k} doc={{ name: k, doc: "Not a documented setting here: a typo, or a setting of another layer type" }} value={obj[k]}
                path={[...node.path, k]} disabled={!editable} set={(v) => setValue(k, v)} onEdit={onEdit} unknown />)}
            </dl>
          </details>
        )}
      </section>
    </div>
  );
}

const num = (v: number) => String(Math.round(v * 1000) / 1000);
function bandLabel(b: ScaleBandDto): string {
  if (b.point || (b.lo === undefined && b.hi === undefined)) return b.value !== undefined ? num(b.value) : "?";
  if (b.lo === undefined) return `< ${num(b.hi!)}`;
  if (b.hi === undefined) return `≥ ${num(b.lo)}`;
  return `${num(b.lo)} – ${num(b.hi)}`;
}
const fileLink = (f: string) => <a href={formatRoute({ view: "file", file: f })} title="Open the file">{f}</a>;

/** The layer's colour scale as a sample legend, where its limits and colours are written, and the scale editor. */
function ScaleSample({ product, layer, variant, hash, onScale, copy }: { product: string; layer: (string | number)[]; variant?: number; hash: string | undefined; onScale: () => void;
  /** makes a private copy of the scale's files for this layer */
  copy?: (scale: ScaleDto) => void }) {
  const [scale, setScale] = useState<ScaleDto>();
  const [problem, setProblem] = useState<string>();
  const key = JSON.stringify([product, layer, variant, hash]);
  useEffect(() => {
    let live = true;
    fetchScale({ product, layer, ...(variant !== undefined ? { variant } : {}) }).then((d) => { if (live) { setScale(d); setProblem(undefined); } },
      (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = [...new Set((scale?.bands ?? []).map((b) => b.source.file))].filter((f) => f !== product);
  const lines = scale?.kind !== "isoband";
  // other products using the limits or the stylesheet
  const others = new Set([...files, ...(scale?.cssFile ? [scale.cssFile] : [])].flatMap((f) => (scale?.usedBy?.[f] ?? []).map((u) => u.file)).filter((f) => f !== product));
  return (
    <div className="scale-sample">
      {problem && <p className="note">{problem}</p>}
      {scale && scale.bands.length === 0 && <p className="note">No limits yet.</p>}
      {scale && scale.bands.length > 0 && (
        <ul aria-label="Sample legend" className={lines ? "sample-legend lines" : "sample-legend"}>
          {scale.bands.map((b, i) => {
            const c = (lines ? b.stroke ?? b.fill : b.fill ?? b.stroke);
            const colour = c?.hex ?? (c?.kind === "rgba" ? c.text : undefined);
            return <li key={i} title={[b.qid, b.className].filter(Boolean).join(" · ") || undefined}>
              <span className={colour ? "swatch" : "swatch none"} style={colour ? { background: colour } : undefined} />{bandLabel(b)}
            </li>;
          })}
        </ul>
      )}
      <p className="note">
        {files.length > 0 && <>Limits in {files.map((f, i) => <span key={f}>{i > 0 && ", "}{fileLink(f)}</span>)}. </>}
        {scale?.cssFile && <>Colours in {fileLink(scale.cssFile)}. </>}
        <button className="link" onClick={onScale}>Edit colour scale</button>
      </p>
      {others.size > 0 && (
        <p className="note">The scale is also used by {others.size} other product{others.size > 1 ? "s" : ""}: editing it changes them too.{" "}
          {copy && scale && <button className="link" title="Copies the limits and the stylesheet next to the originals as <name>-<product> and points this layer at the copies"
            onClick={() => copy(scale)}>Make a private copy for this layer</button>}</p>
      )}
    </div>
  );
}

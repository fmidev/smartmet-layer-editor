// The settings of a WMS layer (or view) as a form: the documented settings of its layer type from the plugin
// reference, the common ones it sets, and on request all common ones. Every change is one JSON edit of the
// product file, saved at once. A layer from an include or a ref: copy is shown read-only.

import { useState } from "react";
import { wmsForm, type JsonEdit, type JsonValue } from "@smartmet-layer-editor/core";
import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { saveBatch } from "../edit/session";
import { valueAt, type Notice } from "./LayerActions";
import { SettingField } from "./PressProperties";
import { useHelpTopic } from "../help/Help";

const STRUCTURAL = ["layer_type", "qid", "tag", "layers", "views", "attributes"];
type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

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
  notify: (n: Notice) => void;
  onSaved: () => Promise<void> | void;
  onClose: () => void;
}

export function WmsSettings({ node, file, hash, root, resolved, beforeSave, blocked, notify, onSaved, onClose }: WmsSettingsProps) {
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
  const edit = async (edits: JsonEdit[], label: string) => {
    if (!editable) return;
    const scoped = beforeSave ? await beforeSave(edits) : edits;
    if (!scoped || scoped.length === 0) return;
    const out = await saveBatch({ label, edits: [{ file, baseHash: hash, json: scoped }] });
    if (out.kind === "saved") { await onSaved(); return; }
    notify({ kind: "error", text: out.kind === "conflict" ? "The file changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
    if (out.kind === "conflict") await onSaved();
  };
  const onEdit = (e: JsonEdit[], l: string) => { void edit(e, l); };
  // A value set inside an object not yet in the file creates the object.
  const setValue = (name: string, v: JsonValue | undefined) => {
    if (v === undefined) { if (Object.hasOwn(obj, name)) onEdit([{ op: "remove", path: [...node.path, name] }], `Remove ${name}`); return; }
    onEdit([isObj(value) ? { op: "set", path: [...node.path, name], value: v } : { op: "set", path: node.path, value: { [name]: v } }], `Set ${name}`);
  };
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
            <details key={g.id} className="wms-group" open={g.open}>
              <summary title={g.doc}><span>{g.title}</span>{n > 0 && <span className="note"> ({n} set)</span>}</summary>
              <p className="note wms-group-doc">{g.doc}</p>
              <dl className="press-fields">
                {g.settings.map((d) => <SettingField key={d.name} doc={d} value={obj[d.name]} path={[...node.path, d.name]} disabled={!editable}
                  set={(v) => setValue(d.name, v)} onEdit={onEdit} />)}
              </dl>
            </details>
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

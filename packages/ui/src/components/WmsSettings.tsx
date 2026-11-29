// The settings of a WMS layer (or view) as a form: the documented settings of its layer type from the plugin
// reference, the common ones it sets, and on request all common ones. Every change is one JSON edit of the
// product file, saved at once. A layer from an include or a ref: copy is shown read-only.

import { useState } from "react";
import { commonSettings, layerSettings, type JsonEdit, type JsonValue, type SettingDoc } from "@smartmet-layer-editor/core";
import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { saveBatch } from "../edit/session";
import { valueAt, type Notice } from "./LayerActions";
import { PressProperties } from "./PressProperties";
import { useHelpTopic } from "../help/Help";

const STRUCTURAL = ["layer_type", "qid", "tag", "layers", "views", "attributes"];

/** The settings shown for a layer type: its own (with those of the types it derives from) first, then the common
 * ones that are set or, with `all`, every common one. */
export function wmsSettings(layerType: string | undefined, value: JsonValue | undefined, all: boolean): SettingDoc[] {
  const byName = commonSettings();
  const common = Object.values(byName);
  // layerSettings ends with the common settings themselves (the same documents)
  const typed = layerType === undefined ? [] : (layerSettings(layerType) ?? []).filter((d) => byName[d.name] !== d);
  const set = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  const rest = common.filter((d) => !typed.some((t) => t.name === d.name) && (all || Object.hasOwn(set, d.name)));
  return [...typed, ...rest].filter((d) => !STRUCTURAL.includes(d.name));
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
  const settings = wmsSettings(node.kind === "view" ? undefined : node.layerType, value, all || node.kind === "view");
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
  return (
    <div className="wms-settings">
      <div className="wms-settings-bar">
        {node.kind !== "view" && <label title="Also the settings common to every layer (inherited from the view and product when not set here)">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All settings
        </label>}
        <button className="link" aria-label="Close settings" onClick={onClose}>close</button>
      </div>
      <PressProperties key={node.path.join("/")} title={title} value={value} path={node.path} settings={settings}
        {...(readOnly ? { readOnly } : {})} onEdit={(e, l) => { void edit(e, l); }} />
    </div>
  );
}

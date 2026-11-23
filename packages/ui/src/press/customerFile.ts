// A JSON file of the customer directory that a press product names (press.settings, press.palette): the path
// rules of the server (press-layers.md §3: relative, no "..", no absolute path), loading and one-step edits.

import { useCallback, useEffect, useState } from "react";
import { parseJsonDoc, type JsonEdit, type JsonValue } from "@smartmet-layer-editor/core";
import type { FileDto } from "@smartmet-layer-editor/server/dto";
import { api, ApiError } from "../api";
import { saveBatch } from "../edit/session";

/** The checkout path of a customer file named relative to the customer directory, or why it cannot be used. */
export function customerFilePath(productFile: string, rel: string, what: string): string | { error: string } {
  const m = /^dali\/customers\/([^/]+)\//.exec(productFile);
  if (!m) return { error: "The product is not in a Dali customer directory" };
  if (rel === "" || rel.startsWith("/") || rel.split("/").includes("..")) return { error: `${what} must be a path inside the customer directory` };
  if (!rel.endsWith(".json")) return { error: `${what} must name a .json file` };
  return `dali/customers/${m[1]}/${rel}`;
}

export type CustomerFile =
  | { state: "loading" }
  | { state: "missing" }
  | { state: "invalid"; reason: string }
  | { state: "ok"; doc: { [k: string]: JsonValue }; hash: string };

/** Loads the file and returns it with an edit function that creates the file ("{}") when it is missing. */
export function useCustomerFile(file: string | undefined, notify: (n: { kind: "error" | "note"; text: string }) => void) {
  const [f, setF] = useState<CustomerFile>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    if (!file) return;
    api<FileDto>("/api/file", { file }).then((d) => {
      if (d.text === undefined || !d.hash) { setF({ state: "invalid", reason: "The file cannot be read as text" }); return; }
      const v = parseJsonDoc(d.text).value;
      if (v === null || typeof v !== "object" || Array.isArray(v)) { setF({ state: "invalid", reason: "The file is not a JSON object" }); return; }
      setF({ state: "ok", doc: v, hash: d.hash });
    }, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) setF({ state: "missing" });
      else setF({ state: "invalid", reason: e instanceof Error ? e.message : String(e) });
    });
  }, [file]);
  useEffect(() => { setF({ state: "loading" }); load(); }, [load]);

  const edit = async (edits: JsonEdit[], label: string): Promise<boolean> => {
    if (!file || (f.state !== "ok" && f.state !== "missing")) return false;
    setBusy(true);
    try {
      const req = f.state === "missing" ? { file, baseHash: "", create: "{\n}\n", json: edits } : { file, baseHash: f.hash, json: edits };
      const out = await saveBatch({ edits: [req], label });
      if (out.kind !== "saved") notify({ kind: "error", text: out.kind === "conflict" ? "The file changed meanwhile; it was read again." : out.kind === "refused" ? out.reason : out.message });
      load();
      return out.kind === "saved";
    } finally { setBusy(false); }
  };
  return { file: f, busy, edit };
}

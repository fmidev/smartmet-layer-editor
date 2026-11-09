import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openCheckout } from "@smartmet-layer-editor/core";
import { createApp } from "../src/app.js";
import { confinedFs } from "../src/confine.js";
import type { EventDto, TreeDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import { CheckoutState } from "../src/state.js";
import { writeFixture } from "./fixture.js";

let fx: ReturnType<typeof writeFixture>;
let state: CheckoutState | undefined;
let events: EventDto[];

beforeEach(() => {
  fx = writeFixture();
  events = [];
});

afterEach(() => {
  state?.close();
  state = undefined;
  fx.cleanup();
});

/** Resolves once `pred` holds for the events so far; rejects after `ms`. */
async function until(pred: (es: EventDto[]) => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred(events)) {
    if (Date.now() > end) throw new Error(`timeout; events: ${JSON.stringify(events)}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const isReady = (e: EventDto) => e.type === "index" && e.state === "ready";
/** The last index event says ready (the app's background analysis may send `analysis` events after it). */
const lastIsReady = (es: EventDto[]) => {
  const index = es.filter((e) => e.type !== "analysis");
  return index.length > 0 && isReady(index[index.length - 1]);
};
const quiet = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Number of rebuilds started: index events going from ready (or nothing) to building. */
function rebuilds(es: EventDto[]): number {
  let n = 0;
  let building = false;
  for (const e of es) {
    if (e.type !== "index") continue;
    if (e.state === "building" && !building) n++;
    building = e.state === "building";
  }
  return n;
}

function open(): CheckoutState {
  const co = openCheckout(confinedFs(fx.conf), fx.conf);
  state = new CheckoutState(co, { watch: true });
  state.subscribe((e) => events.push(e));
  state.start();
  return state;
}

describe("CheckoutState", () => {
  it("change event after a write", async () => {
    const s = open();
    await until(lastIsReady);
    expect(s.index()).toBeDefined();
    expect(s.status()).toMatchObject({ state: "ready", done: 5, total: 5 });
    events.length = 0;

    fx.write("wms/customers/fmi/layers/temp.css", ".cold { fill: #00f; }\n");
    await until(lastIsReady);
    await quiet(400);
    const changed = events.filter((e) => e.type === "changed");
    expect(changed).toEqual([{ type: "changed", files: ["wms/customers/fmi/layers/temp.css"] }]);
    expect(events[0]).toEqual(changed[0]);
    const index = events.slice(1);
    expect(index[0]).toMatchObject({ type: "index", state: "building" });
    expect(index[index.length - 1]).toEqual({ type: "index", state: "ready", done: 5, total: 5, builtAt: expect.any(String) });
    expect(rebuilds(events)).toBe(1);
  });

  it("own writes: one changed event and one rebuild, the watcher's report dropped", async () => {
    const s = open();
    await until(lastIsReady);
    events.length = 0;
    fx.write("wms/customers/fmi/layers/temp.css", ".cold { fill: #00f; }\n");
    s.noteWritten(["wms/customers/fmi/layers/temp.css"]);
    expect(events[0]).toEqual({ type: "changed", files: ["wms/customers/fmi/layers/temp.css"] });
    await until(lastIsReady);
    await quiet(600);
    expect(events.filter((e) => e.type === "changed")).toHaveLength(1);
    expect(rebuilds(events)).toBe(1);

    // A later external change of the same file is reported as usual.
    events.length = 0;
    fx.write("wms/customers/fmi/layers/temp.css", ".cold { fill: #00e; }\n");
    await until((es) => es.some((e) => e.type === "changed"));
    await until(lastIsReady);
  });

  it("ignores editor temp files", async () => {
    open();
    await until(lastIsReady);
    events.length = 0;
    fx.write("wms/customers/fmi/layers/.temp.css.swp", "x");
    fx.write("wms/customers/fmi/layers/temp.css~", "x");
    await quiet(600);
    expect(events).toEqual([]);
  });

  it("coalesces a burst of changes", async () => {
    const s = open();
    await until(lastIsReady);
    events.length = 0;
    const t = Date.now();
    for (let i = 0; i < 200; i++) fx.write(`wms/customers/fmi/layers/burst/b${i}.json`, `{ "i": ${i} }\n`);
    expect(Date.now() - t).toBeLessThan(100);
    await until(lastIsReady);
    await quiet(800);
    const changed = events.filter((e): e is EventDto & { type: "changed" } => e.type === "changed");
    expect(changed).toHaveLength(1);
    expect(changed[0].files).toContain("wms/customers/fmi/layers/burst/b199.json");
    expect(changed[0].files.length).toBeGreaterThanOrEqual(200);
    expect(rebuilds(events)).toBeGreaterThanOrEqual(1);
    expect(rebuilds(events)).toBeLessThanOrEqual(2);
    expect(s.status().state).toBe("ready");
  });

  it("reports a file replaced by rename every time, then written in place", async () => {
    open();
    await until(lastIsReady);
    events.length = 0;
    const rel = "wms/customers/fmi/layers/temp.css";
    const abs = `${fx.conf}/${rel}`;
    const changedNaming = (es: EventDto[]) => es.filter((e) => e.type === "changed" && e.files.includes(rel)).length;
    // The way editors save: write a temp file, rename it over the original.
    for (let i = 1; i <= 2; i++) {
      fs.writeFileSync(`${abs}.tmp${i}`, `.c${i} { fill: #00${i}; }\n`);
      fs.renameSync(`${abs}.tmp${i}`, abs);
      await until((es) => changedNaming(es) === i);
      await until(lastIsReady);
    }
    fs.writeFileSync(abs, ".c3 { fill: #003; }\n");
    await until((es) => changedNaming(es) === 3);
  });

  it("reports files in a new subdirectory and stops watching removed ones", async () => {
    const s = open();
    await until(lastIsReady);
    events.length = 0;
    const dir = "wms/customers/fmi/layers/new/deeper";
    fx.write(`${dir}/n.json`, "{}\n");
    await until((es) => es.some((e) => e.type === "changed" && e.files.includes(`${dir}/n.json`)));
    await until(() => s.watching().includes(dir));
    fx.write(`${dir}/m.json`, "{}\n");
    await until((es) => es.some((e) => e.type === "changed" && e.files.includes(`${dir}/m.json`)));

    events.length = 0;
    fs.rmSync(`${fx.conf}/wms/customers/fmi/layers/new`, { recursive: true });
    await until(() => !s.watching().some((d) => d.startsWith("wms/customers/fmi/layers/new")));
    await until(lastIsReady);
    const files = events.flatMap((e) => (e.type === "changed" ? e.files : []));
    expect(files).toContain("wms/customers/fmi/layers/new");
    // A removed directory reports itself by its own name; that is not a file below it.
    expect(files).not.toContain(`${dir}/deeper`);
  });

  it("watches directories only, never outside the checkout, and close releases them", async () => {
    fs.mkdirSync(`${fx.tmp}/outside`);
    fs.symlinkSync(`${fx.tmp}/outside`, `${fx.conf}/wms/customers/fmi/layers/out`);
    const s = open();
    await until(lastIsReady);
    expect(s.watching()).toEqual(
      expect.arrayContaining(["wms", "wms/customers/fmi/layers/isobands", "dali/customers/fmi/products"]),
    );
    expect(s.watching().some((d) => d.endsWith(".json") || d.endsWith(".css"))).toBe(false);
    expect(s.watching()).not.toContain("wms/customers/fmi/layers/out");
    events.length = 0;
    fs.writeFileSync(`${fx.tmp}/outside/x.json`, "{}\n");
    await quiet(600);
    expect(events).toEqual([]);
    s.close();
    expect(s.watching()).toEqual([]);
  });

  it("a failed build reports failed, and the next change retries", async () => {
    // more than one batch of products, so the build pauses
    for (let i = 0; i < 12; i++) fx.write(`wms/customers/many/products/p${i}.json`, '{ "title": "P" }\n');
    const logged: unknown[] = [];
    let fail = true;
    const co = openCheckout(confinedFs(fx.conf), fx.conf);
    state = new CheckoutState(co, {
      watch: true,
      log: (e) => logged.push(e),
      pause: async () => {
        if (fail) throw new Error("boom");
      },
    });
    const s = state;
    s.subscribe((e) => events.push(e));
    s.start();
    await until((es) => es.some((e) => e.type === "index" && e.state === "failed"));
    expect(s.status().state).toBe("failed");
    expect(s.status().builtAt).toBeUndefined();
    expect(s.index()).toBeUndefined();
    expect(String(logged[0])).toContain("boom");

    fail = false;
    events.length = 0;
    fx.write("wms/customers/fmi/layers/temp.css", ".x { fill: #000; }\n");
    await until(lastIsReady);
    expect(s.index()).toBeDefined();
    const last = events[events.length - 1];
    expect(last).toMatchObject({ type: "index", state: "ready", builtAt: s.status().builtAt });
    expect(s.status().builtAt).toEqual(expect.any(String));
  });

  it("problems say updating while a rebuild serves the previous index", async () => {
    const token = newToken();
    let port = 0;
    let gate: Promise<void> = Promise.resolve();
    let release!: () => void;
    for (let i = 0; i < 12; i++) fx.write(`wms/customers/many/products/p${i}.json`, '{ "title": "P" }\n');
    const { app, state: st } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, pause: () => gate, log: () => {} });
    try {
      st.subscribe((e) => events.push(e));
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as AddressInfo).port;
      const get = async (p: string) => (await fetch(`http://127.0.0.1:${port}${p}`, { headers: { authorization: `Bearer ${token}` } })).json();
      await until(lastIsReady);
      expect(await get("/api/problems")).toMatchObject({ indexing: false });
      expect((await get("/api/problems")).updating).toBeUndefined();

      gate = new Promise<void>((r) => (release = r));
      const from = events.length;
      void st.rebuild();
      await until((es) => es.slice(from).some((e) => e.type === "index" && e.state === "building"));
      const during = await get("/api/problems");
      expect(during).toMatchObject({ indexing: true, updating: true });
      expect(during.products.length).toBeGreaterThan(0);
      release();
      await until(lastIsReady);
    } finally {
      release?.();
      await app.close();
    }
  });

  it("deleted product gives 404 afterwards", async () => {
    const token = newToken();
    let port = 0;
    const { app, state: st } = await createApp({ conf: fx.conf, token, port: () => port, watch: true, log: () => {} });
    try {
      st.subscribe((e) => events.push(e));
      await app.listen({ host: "127.0.0.1", port: 0 });
      port = (app.server.address() as AddressInfo).port;
      const get = (p: string) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { authorization: `Bearer ${token}` } });
      const rel = "wms/customers/fmi/products/broken.json";
      await until(lastIsReady);
      expect((await get(`/api/product?file=${encodeURIComponent(rel)}`)).status).toBe(200);
      events.length = 0;

      fs.rmSync(`${fx.conf}/${rel}`);
      await until((es) => es.some((e) => e.type === "changed" && e.files.includes(rel)));
      expect((await get(`/api/product?file=${encodeURIComponent(rel)}`)).status).toBe(404);
      expect((await get(`/api/file?file=${encodeURIComponent(rel)}`)).status).toBe(404);
      await until(lastIsReady);
      const tree = (await (await get("/api/tree")).json()) as TreeDto;
      expect(tree.roots[0].customers[0].products.map((p) => p.file)).not.toContain(rel);
      const problems = await (await get("/api/problems")).json();
      expect(problems.products.map((p: { file: string }) => p.file)).not.toContain(rel);
    } finally {
      await app.close();
    }
  });
});

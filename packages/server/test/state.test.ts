import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openCheckout } from "@tessera/core";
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
const lastIsReady = (es: EventDto[]) => es.length > 0 && isReady(es[es.length - 1]);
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
    expect(index[index.length - 1]).toEqual({ type: "index", state: "ready", done: 5, total: 5 });
    expect(rebuilds(events)).toBe(1);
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

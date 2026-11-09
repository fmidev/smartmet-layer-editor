// A small checkout written into a temp directory for the API and state tests.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** The include target of temperature.json; a leading comment puts its object on line 2. */
export const ISOBANDS = '// isobands for temperature\n{\n  "layer_type": "isoband",\n  "parameter": "Temperature",\n  "css": "temp.css"\n}\n';
export const CSS = ".cold { fill: #0000ff; }\n.warm { fill: #ff0000; }\n";
export const BROKEN = '{\n  "title": "Broken"\n  "views": []\n}\n';

const FILES: Record<string, string | Uint8Array> = {
  "wms/customers/fmi/products/temperature.json":
    '{\n  "title": "Temperature",\n  "views": [\n    {\n      "layers": [\n        "json:isobands/t.json"\n      ]\n    }\n  ]\n}\n',
  "wms/customers/fmi/products/variants.json": JSON.stringify(
    {
      title: "Base",
      views: [{ layers: [{ qid: "l1", layer_type: "map", parameter: "Temperature" }] }],
      variants: [
        { name: "fmi:v1", title: "Variant 1" },
        { name: "fmi:v2", title: "Variant 2" },
      ],
    },
    null,
    2,
  ) + "\n",
  "wms/customers/fmi/products/broken.json": BROKEN,
  "wms/customers/fmi/products/latin1.json": new Uint8Array([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xe4, 0x22, 0x7d, 0x0a]),
  "wms/customers/fmi/layers/isobands/t.json": ISOBANDS,
  "wms/customers/fmi/layers/isobands/t-copy.json": ISOBANDS,
  "wms/customers/fmi/layers/temp.css": CSS,
  "wms/resources/shared.css": ".b { fill: blue; }\n",
  "dali/customers/fmi/products/d.json": '{ "title": "Dali", "views": [] }\n',
};

/** Writes the fixture checkout below a new temp directory; returns the (real) temp dir and checkout path. */
export function writeFixture(): { tmp: string; conf: string; write(rel: string, text: string | Uint8Array): void; cleanup(): void } {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-api-")));
  const conf = path.join(tmp, "conf");
  const write = (rel: string, text: string | Uint8Array) => {
    const abs = path.join(conf, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  };
  for (const [rel, text] of Object.entries(FILES)) write(rel, text);
  return { tmp, conf, write, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

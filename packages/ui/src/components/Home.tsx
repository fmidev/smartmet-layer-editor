import type { StatusDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

export function Home({ status, tree }: { status?: StatusDto; tree?: TreeDto }) {
  const roots = tree?.roots ?? [];
  const products = roots.reduce((n, r) => n + r.customers.reduce((m, c) => m + c.products.length, 0), 0);
  const index = status?.index;
  return (
    <div className="home">
      <h2>Slayer</h2>
      <dl>
        <dt>Checkout</dt><dd className="checkout">{tree?.checkout ?? status?.checkout ?? "…"}</dd>
        <dt>Roots</dt><dd>{roots.length}</dd>
        <dt>Products</dt><dd>{products}</dd>
        <dt>Index</dt><dd>{index ? (index.state === "building" ? `building ${index.done}/${index.total}` : index.state) : "…"}</dd>
      </dl>
      <p><a href={formatRoute({ view: "problems" })}>Problems</a></p>
      <p><a href={formatRoute({ view: "duplicates" })}>Duplication report</a></p>
      {roots.some((r) => r.root === "dali") && <p><a href={formatRoute({ view: "press-browse" })}>Browse press products</a> · <a href={formatRoute({ view: "press-new" })}>New press product</a></p>}
      <p className="note">Pick a product in the tree or search for a file, then switch between resolved and raw views.</p>
    </div>
  );
}

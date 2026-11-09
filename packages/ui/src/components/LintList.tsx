import type { LintResultDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

/** As the server's commit gate: an error, or a tool that should have run but could not, blocks a commit. */
export function lintBlocks(r: LintResultDto): boolean {
  return r.problems.some((p) => p.severity === "error") || r.tools.some((t) => !t.ran && t.reason !== undefined);
}

/** The linters' results: tool availability, then the problems grouped by file with links to file:line. */
export function LintList({ lint }: { lint: LintResultDto }) {
  const byFile = new Map<string, LintResultDto["problems"]>();
  for (const p of lint.problems) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p]);
  const vnuDown = lint.tools.some((t) => t.name === "vnu" && !t.ran && t.reason !== undefined);
  return (
    <div className="lint">
      <ul className="lint-tools">
        {lint.tools.map((t) => (
          <li key={t.name} className={!t.ran && t.reason !== undefined ? "error" : undefined}>
            <strong>{t.name}</strong>{": "}
            {t.ran ? "ran" : !t.available ? "not available" : t.reason !== undefined ? "could not run" : "not needed"}
            {t.reason !== undefined && <> ({t.reason})</>}
          </li>
        ))}
      </ul>
      {vnuDown && <p className="note">vnu (the SVG validator, needs java) could not run: SVG files need "Commit anyway (linter problems)".</p>}
      <p className="note">resources/ is not linted by the editor (it cannot edit or commit there); the repository's validate-*.sh scripts also check it.</p>
      {lint.problems.length === 0 ? <p>No linter problems.</p> : [...byFile].map(([file, ps]) => (
        <section key={file} className="lint-file">
          <h4><a href={formatRoute({ view: "file", file })}>{file}</a></h4>
          <ul>
            {ps.map((p, i) => (
              <li key={i} className={`issue ${p.severity}`}>
                <span className="sev">{p.severity}</span>{" "}
                {p.line !== undefined
                  ? <a href={formatRoute({ view: "file", file, line: p.line })}>{p.line}{p.column !== undefined ? `:${p.column}` : ""}</a>
                  : null}{" "}
                <span>{p.message}</span>
                <span className="note"> {p.tool}{p.rule ? ` ${p.rule}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

import type { IssueDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

const RANK = { error: 0, warning: 1, info: 2 } as const;

export function IssueList({ issues, productFile }: { issues: IssueDto[]; productFile: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className="issues">
      {[...issues].sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((i, k) => {
        const file = i.file ?? productFile;
        return (
          <li key={k} className={`issue ${i.severity}`}>
            <span className="sev">{i.severity}</span> <span className="code">{i.code}</span> <span className="msg">{i.message}</span>{" "}
            <a href={formatRoute({ view: "file", file, ...(i.line === undefined ? {} : { line: i.line }) })}>{file}{i.line === undefined ? "" : `:${i.line}`}</a>
          </li>
        );
      })}
    </ul>
  );
}

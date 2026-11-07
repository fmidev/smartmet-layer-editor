import type { IssueDto } from "@tessera/server/dto";
import { formatRoute } from "../route";

export function IssueList({ issues, productFile }: { issues: IssueDto[]; productFile: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className="issues">
      {issues.map((i, k) => {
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

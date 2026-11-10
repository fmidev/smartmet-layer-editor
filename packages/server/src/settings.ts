// The checkout's own Slayer settings: `.slayer.json` at the checkout root, committed with the
// configuration so the whole team shares them. Missing file: the defaults. A file that cannot be read
// or does not fit is reported once (until it changes) and the defaults apply, so a mistake never
// relaxes a policy.
//
//   { "git": { "requirePullRequest": false } }
//
// git.requirePullRequest (default true): changes reach the default branch through a pull request, and
// pushing directly to it is an emergency path (drawn in red, confirmed by typing the branch name,
// logged). false (e.g. projects without review, such as international ones): a direct push to the
// default branch is an ordinary option. Either way a push is never forced.
import * as fs from "node:fs";
import * as path from "node:path";

export const SETTINGS_FILE = ".slayer.json";

export interface ProjectSettings {
  git: { requirePullRequest: boolean };
}

export const DEFAULT_SETTINGS: ProjectSettings = { git: { requirePullRequest: true } };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** Parses the settings text; throws an Error naming the problem. */
export function parseSettings(text: string): ProjectSettings {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`not valid JSON (${(err as Error).message})`);
  }
  if (!isObj(json)) throw new Error("expected an object");
  for (const k of Object.keys(json)) if (k !== "git") throw new Error(`unknown setting "${k}"`);
  const settings: ProjectSettings = { git: { ...DEFAULT_SETTINGS.git } };
  if (json.git !== undefined) {
    if (!isObj(json.git)) throw new Error('"git" must be an object');
    for (const [k, v] of Object.entries(json.git)) {
      if (k !== "requirePullRequest") throw new Error(`unknown setting "git.${k}"`);
      if (typeof v !== "boolean") throw new Error('"git.requirePullRequest" must be true or false');
      settings.git.requirePullRequest = v;
    }
  }
  return settings;
}

/** Reads `.slayer.json` of a checkout each time it is asked (the file is small and may change with the branch). */
export class SettingsReader {
  private warned: string | undefined;

  constructor(
    private readonly dir: string,
    private readonly log: (err: unknown) => void,
  ) {}

  read(): ProjectSettings {
    const file = path.join(this.dir, SETTINGS_FILE);
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.warned = undefined;
        return DEFAULT_SETTINGS;
      }
      return this.bad(`cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"})`);
    }
    try {
      const s = parseSettings(text);
      this.warned = undefined;
      return s;
    } catch (err) {
      return this.bad((err as Error).message);
    }
  }

  private bad(problem: string): ProjectSettings {
    const text = `${SETTINGS_FILE} ${problem}: using the defaults (pull requests required)`;
    if (this.warned !== text) this.log(new Error(text));
    this.warned = text;
    return DEFAULT_SETTINGS;
  }
}

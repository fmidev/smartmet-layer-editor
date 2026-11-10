import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings, SettingsReader, SETTINGS_FILE } from "../src/settings.js";

describe("project settings", () => {
  it("parses git.requirePullRequest and defaults to true", () => {
    expect(parseSettings("{}")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('{ "git": {} }').git.requirePullRequest).toBe(true);
    expect(parseSettings('{ "git": { "requirePullRequest": false } }').git.requirePullRequest).toBe(false);
    for (const bad of ["", "[]", '{ "gti": {} }', '{ "git": 1 }', '{ "git": { "requirePullRequest": "no" } }', '{ "git": { "x": true } }'])
      expect(() => parseSettings(bad), bad).toThrow();
  });

  it("reads the file; a bad file is reported once and keeps pull requests required", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slayer-settings-"));
    const logged: unknown[] = [];
    const r = new SettingsReader(dir, (x) => logged.push(x));
    expect(r.read().git.requirePullRequest).toBe(true);
    fs.writeFileSync(path.join(dir, SETTINGS_FILE), '{ "git": { "requirePullRequest": false } }');
    expect(r.read().git.requirePullRequest).toBe(false);
    fs.writeFileSync(path.join(dir, SETTINGS_FILE), '{ "git": { "requirePullRequest": 0 } }');
    expect(r.read().git.requirePullRequest).toBe(true);
    expect(r.read().git.requirePullRequest).toBe(true);
    expect(logged).toHaveLength(1);
    expect(String(logged[0])).toMatch(/\.slayer\.json.*true or false/);
    fs.rmSync(dir, { recursive: true });
  });
});

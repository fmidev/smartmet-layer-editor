export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type JsonPath = (string | number)[];
export type Severity = "error" | "warning" | "info";
export interface Issue { severity: Severity; code: string; message: string; file?: string; path?: JsonPath; }
export interface Origin { file: string; path: JsonPath; via?: "include" | "ref" | "substitution"; }

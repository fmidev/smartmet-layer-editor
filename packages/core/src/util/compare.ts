/**
 * Compare strings in UTF-8 byte order (as strcmp / std::map<std::string> in the server).
 * Code-point order equals UTF-8 byte order; plain `<` compares UTF-16 code units, which
 * differs for characters beyond the BMP. No Buffer: core stays free of Node-only APIs.
 */
export function compareBytes(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(j)!;
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  const ra = a.length - i;
  const rb = b.length - j;
  return ra === rb ? 0 : ra < rb ? -1 : 1;
}

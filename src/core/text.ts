const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", hellip: "…",
  trade: "™", reg: "®", copy: "©", euro: "€", pound: "£", yen: "¥", cent: "¢", eacute: "é",
};

/** What codes 128-159 mean in HTML. TextDecoder gets these wrong in some Node 22 releases. */
const WINDOWS_1252 = [..."€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ"];

/** Decode HTML entities and trim: providers send titles like "AT&amp;T&#39;s plan". */
export function cleanText(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (match, decimal, hex, name) => {
      if (name) return NAMED_ENTITIES[name] ?? match;
      const code = decimal ? Number(decimal) : parseInt(hex, 16);
      if (code === 0 || code > 0x10ffff) return match;
      return WINDOWS_1252[code - 128] ?? String.fromCodePoint(code);
    })
    .trim();
}

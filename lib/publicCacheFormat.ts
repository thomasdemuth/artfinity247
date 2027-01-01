// How lib/publicCache.ts stores an answer: JSON, with Dates, Maps and Sets kept as what they are (plain JSON would
// turn them into text, so a page would break on its second visit only). Pure.
const KEY = "$af";

function encode(v: unknown): unknown {
  if (v instanceof Date) return { [KEY]: "date", v: v.toISOString() };
  if (v instanceof Map) return { [KEY]: "map", v: Array.from(v, ([k, x]) => [encode(k), encode(x)]) };
  if (v instanceof Set) return { [KEY]: "set", v: Array.from(v, encode) };
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === "object") {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
    return KEY in v ? { [KEY]: "object", v: Object.entries(o) } : o; // saved JSON that happens to use our key
  }
  return v;
}

function decode(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decode);
  if (!v || typeof v !== "object") return v;
  const t = v as { [KEY]?: string; v?: unknown };
  if (t[KEY] === "date") return new Date(t.v as string);
  if (t[KEY] === "map") return new Map((t.v as unknown[]).map((e) => decode(e) as [unknown, unknown]));
  if (t[KEY] === "set") return new Set((t.v as unknown[]).map(decode));
  if (t[KEY] === "object") return Object.fromEntries((t.v as [string, unknown][]).map(([k, x]) => [k, decode(x)]));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
}

/** `undefined` comes back as null inside lists and is left out of objects, as in JSON. */
export const pack = (v: unknown): string => JSON.stringify({ v: encode(v) });
export const unpack = <T>(s: string): T => decode((JSON.parse(s) as { v?: unknown }).v) as T;

/**
 * A small YAML reader for Kubernetes manifests (the agent has no dependencies). It understands what such files
 * use: block mappings and sequences, plain / quoted scalars, one-line flow collections `[a, b]` and `{a: b}`, block
 * scalars (`|`, `>`), comments and several documents separated by `---`. Anchors, aliases, tags, complex keys and
 * multi-line plain or flow scalars are rejected with a message, never guessed.
 */
export class YamlError extends Error {}

type Line = { indent: number; text: string; no: number };
export type YamlValue = null | boolean | number | string | YamlValue[] | { [key: string]: YamlValue };

const MAX_LINES = 6000;
const MAX_DEPTH = 24;
const MAX_DOCS = 20;

const err = (no: number, msg: string): never => {
  throw new YamlError(`line ${no}: ${msg}`);
};

/** Removes a comment (` #` outside quotes, or a line that starts with `#`). */
function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === "\\" && q === '"') i++;
      else if (c === q) {
        if (q === "'" && s[i + 1] === "'") i++;
        else q = null;
      }
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s[{,:]/.test(s[i - 1]!)) q = c;
    } else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i);
  }
  return s;
}

function unquote(raw: string, no: number): { value: string; end: number } {
  const q = raw[0]!;
  let out = "";
  for (let i = 1; i < raw.length; i++) {
    const c = raw[i]!;
    if (q === "'") {
      if (c === "'") {
        if (raw[i + 1] === "'") { out += "'"; i++; continue; }
        return { value: out, end: i + 1 };
      }
      out += c;
    } else if (c === '"') {
      return { value: out, end: i + 1 };
    } else if (c === "\\") {
      const n = raw[++i];
      if (n === undefined) break;
      const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/", "0": "\0", " ": " ", e: "\x1b" };
      if (n in map) out += map[n]!;
      else if (n === "x" || n === "u") {
        const len = n === "x" ? 2 : 4;
        const hex = raw.slice(i + 1, i + 1 + len);
        if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) err(no, "invalid escape sequence");
        out += String.fromCharCode(parseInt(hex, 16));
        i += len;
      } else err(no, `unsupported escape \\${n}`);
    } else out += c;
  }
  return err(no, "quoted text is not closed on the same line");
}

function plain(s: string): YamlValue {
  if (s === "" || s === "~" || s === "null" || s === "Null" || s === "NULL") return null;
  if (s === "true" || s === "True" || s === "TRUE") return true;
  if (s === "false" || s === "False" || s === "FALSE") return false;
  if (/^[-+]?\d+$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) && !/^[-+]?0\d/.test(s) ? n : s;
  }
  if (/^[-+]?(\d+\.\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return Number(s);
  return s;
}

const UNSUPPORTED_START = /^[&*!%@`]/;

/** One-line value: scalar or flow collection. */
function inline(text: string, no: number): YamlValue {
  const s = text.trim();
  if (s.startsWith("[") || s.startsWith("{")) {
    const p = { s, i: 0 };
    const v = flow(p, no, 0);
    skipWs(p);
    if (p.i !== s.length) err(no, "unexpected text after the flow collection");
    return v;
  }
  if (s.startsWith('"') || s.startsWith("'")) {
    const u = unquote(s, no);
    if (s.slice(u.end).trim() !== "") err(no, "unexpected text after the quoted value");
    return u.value;
  }
  if (UNSUPPORTED_START.test(s)) err(no, "anchors, aliases and tags are not supported");
  return plain(s);
}

type P = { s: string; i: number };
const skipWs = (p: P): void => {
  while (p.i < p.s.length && /\s/.test(p.s[p.i]!)) p.i++;
};

function flow(p: P, no: number, depth: number): YamlValue {
  if (depth > MAX_DEPTH) err(no, "nested too deeply");
  skipWs(p);
  const c = p.s[p.i];
  if (c === "[") {
    p.i++;
    const arr: YamlValue[] = [];
    for (;;) {
      skipWs(p);
      if (p.s[p.i] === "]") { p.i++; return arr; }
      arr.push(flow(p, no, depth + 1));
      skipWs(p);
      if (p.s[p.i] === ",") p.i++;
      else if (p.s[p.i] !== "]") err(no, "expected , or ] in a list");
    }
  }
  if (c === "{") {
    p.i++;
    const obj: { [key: string]: YamlValue } = Object.create(null);
    for (;;) {
      skipWs(p);
      if (p.s[p.i] === "}") { p.i++; return obj; }
      const k = String(flowScalar(p, no, true));
      skipWs(p);
      if (p.s[p.i] !== ":") err(no, "expected : in a map");
      p.i++;
      skipWs(p);
      const v = p.s[p.i] === "," || p.s[p.i] === "}" ? null : flow(p, no, depth + 1);
      if (k in obj) err(no, `duplicate key "${k.slice(0, 40)}"`);
      obj[k] = v;
      skipWs(p);
      if (p.s[p.i] === ",") p.i++;
      else if (p.s[p.i] !== "}") err(no, "expected , or } in a map");
    }
  }
  return flowScalar(p, no, false);
}

function flowScalar(p: P, no: number, asKey: boolean): YamlValue {
  skipWs(p);
  const c = p.s[p.i];
  if (c === '"' || c === "'") {
    const u = unquote(p.s.slice(p.i), no);
    p.i += u.end;
    return u.value;
  }
  if (c === undefined) return err(no, "unexpected end of the line");
  if (c === "[" || c === "{") return flow(p, no, 1);
  if (UNSUPPORTED_START.test(c)) err(no, "anchors, aliases and tags are not supported");
  const start = p.i;
  while (p.i < p.s.length) {
    const ch = p.s[p.i]!;
    if (ch === "," || ch === "]" || ch === "}") break;
    if (ch === ":" && (p.i + 1 >= p.s.length || /[\s,\]}]/.test(p.s[p.i + 1]!))) break;
    p.i++;
  }
  const raw = p.s.slice(start, p.i).trim();
  return asKey ? raw : plain(raw);
}

/** Splits `key: value`; null when the line is not a mapping entry. */
function splitKey(text: string, no: number): { key: string; rest: string } | null {
  if (text.startsWith("? ")) err(no, "complex keys are not supported");
  let key: string;
  let i: number;
  if (text[0] === '"' || text[0] === "'") {
    const u = unquote(text, no);
    key = u.value;
    i = u.end;
    while (text[i] === " ") i++;
    if (text[i] !== ":" || (i + 1 < text.length && text[i + 1] !== " ")) return null;
    return { key, rest: text.slice(i + 1).trim() };
  }
  if (text[0] === "[" || text[0] === "{") return null;
  for (i = 0; i < text.length; i++) {
    if (text[i] === ":" && (i + 1 === text.length || text[i + 1] === " ")) {
      key = text.slice(0, i).trim();
      if (UNSUPPORTED_START.test(key)) err(no, "anchors, aliases and tags are not supported");
      if (key === "<<") err(no, "merge keys (<<) are not supported");
      return { key, rest: text.slice(i + 1).trim() };
    }
  }
  return null;
}

class Reader {
  pos = 0;
  constructor(readonly raw: string[], readonly firstNo: number) {}
  /** significant lines are parsed on demand so block scalars can read raw lines */
  private cache = new Map<number, Line | null>();

  lineAt(i: number): Line | null {
    if (this.cache.has(i)) return this.cache.get(i)!;
    let r: Line | null = null;
    const raw = this.raw[i];
    if (raw !== undefined) {
      const no = this.firstNo + i;
      const indent = raw.length - raw.trimStart().length;
      if (raw.slice(0, indent).includes("\t")) err(no, "tabs cannot be used for indentation");
      const text = stripComment(raw.slice(indent)).trimEnd();
      r = text === "" ? null : { indent, text, no };
    }
    this.cache.set(i, r);
    return r;
  }

  /** next significant line (skips blanks and comments) without consuming */
  peek(): Line | null {
    while (this.pos < this.raw.length) {
      const l = this.lineAt(this.pos);
      if (l) return l;
      this.pos++;
    }
    return null;
  }

  replace(l: Line): void {
    this.cache.set(this.pos, l);
  }
}

function parseNode(r: Reader, minIndent: number, depth: number): YamlValue {
  if (depth > MAX_DEPTH) err(r.peek()?.no ?? 0, "nested too deeply");
  const l = r.peek();
  if (!l || l.indent < minIndent) return null;
  if (l.text === "-" || l.text.startsWith("- ")) return parseSeq(r, l.indent, depth);
  if (splitKey(l.text, l.no)) return parseMap(r, l.indent, depth);
  r.pos++;
  return inline(l.text, l.no);
}

function parseSeq(r: Reader, ind: number, depth: number): YamlValue {
  const out: YamlValue[] = [];
  for (;;) {
    const l = r.peek();
    if (!l || l.indent !== ind || !(l.text === "-" || l.text.startsWith("- "))) {
      if (l && l.indent > ind) err(l.no, "unexpected indentation");
      return out;
    }
    const after = l.text.slice(1);
    const rest = after.trimStart();
    if (rest === "") {
      r.pos++;
      out.push(parseNode(r, ind + 1, depth + 1));
    } else {
      // the text after "- " becomes a line of its own at its real column, so "- name: x" followed by "  image: y" is one mapping
      r.replace({ indent: ind + 1 + (after.length - rest.length), text: rest, no: l.no });
      out.push(parseNode(r, ind + 1, depth + 1));
    }
  }
}

function blockScalar(r: Reader, header: string, parentIndent: number, no: number): string {
  const m = /^([|>])([-+]?)([1-9]?)$/.exec(header.trim());
  if (!m) return err(no, "unsupported block scalar header");
  const folded = m[1] === ">";
  const chomp = m[2];
  const lines: string[] = [];
  let blockIndent = m[3] ? parentIndent + Number(m[3]) : -1;
  while (r.pos < r.raw.length) {
    const raw = r.raw[r.pos]!;
    if (raw.trim() === "") { lines.push(""); r.pos++; continue; }
    const ind = raw.length - raw.trimStart().length;
    if (blockIndent < 0) blockIndent = ind;
    if (ind < blockIndent || ind <= parentIndent) break;
    lines.push(raw.slice(blockIndent).replace(/\r$/, ""));
    r.pos++;
  }
  // trailing blank lines belong to the chomping, not to the text
  let trailing = 0;
  while (lines.length > 0 && lines[lines.length - 1] === "") { lines.pop(); trailing++; }
  let text: string;
  if (folded) {
    text = "";
    for (let i = 0; i < lines.length; i++) {
      const cur = lines[i]!;
      if (i === 0) text = cur;
      else if (cur === "") text += "\n";
      else text += (lines[i - 1] === "" || cur.startsWith(" ") ? "" : " ") + cur;
    }
  } else text = lines.join("\n");
  if (lines.length === 0) return "";
  if (chomp === "-") return text;
  if (chomp === "+") return text + "\n".repeat(trailing + 1);
  return text + "\n";
}

function parseMap(r: Reader, ind: number, depth: number): YamlValue {
  const out: { [key: string]: YamlValue } = Object.create(null);
  for (;;) {
    const l = r.peek();
    if (!l || l.indent !== ind) {
      if (l && l.indent > ind) err(l.no, "unexpected indentation");
      return out;
    }
    if (l.text === "-" || l.text.startsWith("- ")) return out; // a sequence at the level of its key ends the mapping
    const kv = splitKey(l.text, l.no);
    if (!kv) return err(l.no, "expected a key: value pair");
    if (kv.key in out) err(l.no, `duplicate key "${kv.key.slice(0, 40)}"`);
    r.pos++;
    let value: YamlValue;
    if (kv.rest === "") {
      const n = r.peek();
      if (n && n.indent === ind && (n.text === "-" || n.text.startsWith("- "))) value = parseSeq(r, ind, depth + 1);
      else value = parseNode(r, ind + 1, depth + 1);
    } else if (kv.rest[0] === "|" || kv.rest[0] === ">") {
      value = blockScalar(r, kv.rest, ind, l.no);
    } else value = inline(kv.rest, l.no);
    out[kv.key] = value;
  }
}

/** All documents of a YAML text (empty documents are skipped). */
export function parseYamlDocuments(text: string): YamlValue[] {
  if (text.includes("\0")) throw new YamlError("the text contains a NUL character");
  const all = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (all.length > MAX_LINES) throw new YamlError(`more than ${MAX_LINES} lines`);
  const docs: YamlValue[] = [];
  let start = 0;
  const flush = (end: number) => {
    const r = new Reader(all.slice(start, end), start + 1);
    if (r.peek()) {
      const v = parseNode(r, 0, 0);
      const rest = r.peek();
      if (rest) err(rest.no, "unexpected text");
      docs.push(v);
    }
    if (docs.length > MAX_DOCS) throw new YamlError(`more than ${MAX_DOCS} documents`);
  };
  for (let i = 0; i < all.length; i++) {
    const t = all[i]!;
    if (t === "---" || t.startsWith("--- ")) {
      if (t.length > 3 && stripComment(t.slice(4)).trim() !== "") throw new YamlError(`line ${i + 1}: content after --- is not supported`);
      flush(i);
      start = i + 1;
    } else if (t === "...") {
      flush(i);
      start = i + 1;
    } else if (t.startsWith("%")) {
      throw new YamlError(`line ${i + 1}: directives are not supported`);
    }
  }
  flush(all.length);
  return docs;
}

// JSON with comments, as OpenCode accepts it in opencode.json: line and block
// comments, trailing commas and a byte order mark. Sanitizing keeps every
// character offset, so edits found in the sanitized text apply to the original.

export function sanitizeJsonc(text: string): string {
  const out = text.split("");
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) {
    out[0] = " ";
    i = 1;
  }
  // Position of a comma that may turn out to be trailing.
  let comma = -1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      comma = -1;
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") out[i++] = " ";
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) throw new SyntaxError("Unclosed JSONC comment");
      const stop = end + 2;
      for (; i < stop; i++) if (text[i] !== "\n" && text[i] !== "\r") out[i] = " ";
    } else if (ch === ",") {
      comma = i++;
    } else if (ch === "}" || ch === "]") {
      if (comma >= 0) out[comma] = " ";
      comma = -1;
      i++;
    } else {
      if (!/\s/.test(ch)) comma = -1;
      i++;
    }
  }
  return out.join("");
}

export function parseJsonc(text: string): any {
  return JSON.parse(sanitizeJsonc(text));
}

export interface JsonNode {
  type: "object" | "array" | "value";
  start: number;
  end: number;
  properties?: { key: string; keyStart: number; value: JsonNode }[];
  items?: JsonNode[];
}

// Locates values in text that JSON.parse already accepted after sanitizing.
export function jsoncTree(text: string): JsonNode {
  const source = sanitizeJsonc(text);
  let i = 0;
  const space = () => { while (i < source.length && /\s/.test(source[i])) i++; };
  const string = () => {
    const start = i++;
    while (source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
    i++;
    return JSON.parse(source.slice(start, i)) as string;
  };
  function value(): JsonNode {
    space();
    const start = i;
    if (source[i] === "{") {
      i++;
      const properties: NonNullable<JsonNode["properties"]> = [];
      space();
      while (source[i] !== "}") {
        const keyStart = i;
        const key = string();
        space();
        i++; // :
        properties.push({ key, keyStart, value: value() });
        space();
        if (source[i] === ",") { i++; space(); }
      }
      i++;
      return { type: "object", start, end: i, properties };
    }
    if (source[i] === "[") {
      i++;
      const items: JsonNode[] = [];
      space();
      while (source[i] !== "]") {
        items.push(value());
        space();
        if (source[i] === ",") { i++; space(); }
      }
      i++;
      return { type: "array", start, end: i, items };
    }
    if (source[i] === '"') {
      string();
    } else {
      while (i < source.length && !/[\s,\]}]/.test(source[i])) i++;
    }
    return { type: "value", start, end: i };
  }
  JSON.parse(source);
  return value();
}

export function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start, offset))![0];
}

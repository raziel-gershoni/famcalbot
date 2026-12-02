// The console (and Sentry) calls of a source file, read as code: what a guard smoke scans when it checks that no log line
// holds a kind of data (scripts/smoke-no-open-meteo.ts: a place or its coordinates; scripts/smoke-no-personal-logs.ts:
// a phone number, an event's or a message's text, a name, an email address). Plain text work, no TypeScript parser.

/** A console call: console.log / info / warn / error / debug. */
export const CONSOLE_CALL = /\bconsole\s*\.\s*(?:log|info|warn|error|debug)\s*\(/g;

/**
 * The text with comments dropped and the words of strings and templates blanked, newlines kept (so a line number stays
 * true); a template's ${...} expressions stay, read the same way. A quote ends at its line (a stray one in a regex cannot
 * swallow the file); a template is read to its closing backtick.
 */
export function maskCode(text: string): string {
  let out = '';
  const template = (from: number): number => {
    // text[from - 1] is the opening backtick; returns the index after the closing one, writing the ${} expressions only
    let i = from;
    out += '`';
    while (i < text.length && text[i] !== '`') {
      if (text[i] === '\\') i += 2;
      else if (text[i] === '$' && text[i + 1] === '{') {
        out += '${';
        i = code(i + 2, true);
        out += '}';
      } else {
        if (text[i] === '\n') out += '\n';
        i++;
      }
    }
    out += '`';
    return i + 1;
  };
  // Writes the code from `from` to the end of the text, or to the } that closes a ${ (when `inTemplate`); returns where it stopped
  const code = (from: number, inTemplate: boolean): number => {
    let i = from;
    let braces = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (c === '/' && text[i + 1] === '*') {
        const close = text.indexOf('*/', i + 2);
        const stop = close < 0 ? text.length : close + 2;
        out += text.slice(i, stop).replace(/[^\n]/g, '');
        i = stop;
      } else if (c === '`') i = template(i + 1);
      else if (c === "'" || c === '"') {
        i++;
        while (i < text.length && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
        out += `${c}${c}`;
        i++;
      } else {
        if (inTemplate && c === '{') braces++;
        if (inTemplate && c === '}') {
          if (braces === 0) return i + 1;
          braces--;
        }
        out += c;
        i++;
      }
    }
    return i;
  };
  code(0, false);
  return out;
}

/** The index just after the parenthesis that closes the one at `open`, in masked text; -1 when it never closes. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

export interface MaskedCall {
  /** The line of the call's name, 1-based */
  line: number;
  /** The call's arguments with their parentheses, masked: no string or comment text, the ${} expressions kept */
  args: string;
}

/** Every call `pattern` finds (a global regex ending at the call's opening parenthesis), with its masked arguments. */
export function callsIn(text: string, pattern: RegExp = CONSOLE_CALL): MaskedCall[] {
  const masked = maskCode(text);
  const calls: MaskedCall[] = [];
  for (const m of masked.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))) {
    const open = m.index! + m[0].length - 1;
    const end = closing(masked, open);
    if (end < 0) continue;
    calls.push({ line: masked.slice(0, m.index).split('\n').length, args: masked.slice(open, end) });
  }
  return calls;
}

/**
 * Each identifier of a call's masked arguments with what follows it: `isValue` is false when a property is read from it
 * (`place.timeZone`, `location.length`) and true when it is the value itself (a ${} expression's end, an argument, an
 * object's key or shorthand, a spread).
 */
export function wordsOf(args: string): { word: string; isValue: boolean; isKey: boolean; afterDot: boolean; owner: string | null }[] {
  return [...args.matchAll(/[A-Za-z_$][\w$]*/g)].map(w => {
    const head = args.slice(0, w.index);
    const after = args.slice(w.index! + w[0].length).trimStart();
    // `owner` is what the word is read from: `user` in `user.name` and `user?.name`, `from` in `msg.from.first_name`
    const before = /([A-Za-z_$][\w$]*)\s*(?:\?\.|\.)\s*$/.exec(head);
    const spread = before !== null && /\.\.\.\s*$/.test(head);
    return {
      word: w[0],
      isValue: !(after.startsWith('.') && !after.startsWith('...')) && !after.startsWith('?.'),
      // An object's key (`{ phone: x }`, `, name: y`): its name, not data; the value after it is read on its own
      isKey: /[{,]\s*$/.test(head) && after.startsWith(':'),
      // Read as a property of something (`user!.name`, `list[0].name`, `(await f()).name` too, whose owner is no name)
      afterDot: /(?:^|[^.])\??\.\s*$/.test(head),
      owner: before && !spread ? before[1] : null,
    };
  });
}

/** A call's masked arguments (with their parentheses, as callsIn gives them) split at its top-level commas. */
export function argsOf(args: string): string[] {
  const inner = args.slice(1, -1);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (inner.slice(start).trim()) parts.push(inner.slice(start));
  return parts;
}

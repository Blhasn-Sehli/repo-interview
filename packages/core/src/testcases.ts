import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ScanResult } from "./scan.js";
import type { Question } from "./verify.js";

// Predict questions taken from the project's own tests. The expected answer is the test's
// assertion, not a model's guess: `t.is(getBodySize('hello'), 5)` becomes "getBodySize is called
// with 'hello': what will the output be?", expected 5. Only plain cases qualify: a call to one
// project function with literal arguments, compared with a literal value (or expected to throw).

/** Test files by common conventions: test folders, *.test.*, *.spec.*, test_*.py, *_test.go, FooTest.java. */
const TEST_PATH =
  /(^|\/)(tests?|__tests__|specs?)\/|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py)$|Tests?\.(java|kt|cs|php)$/i;

export function isTestPath(path: string): boolean {
  return TEST_PATH.test(path);
}

/** One assertion found in a test file, before its function is matched to a source file. */
export interface Assertion {
  /** 1-based line of the assertion */
  line: number;
  /** the call under test, e.g. `getBodySize('hello')` */
  call: string;
  /** the called function's name, e.g. `getBodySize` */
  symbol: string;
  /** the arguments as written, e.g. `'hello'` */
  args: string;
  /** the asserted literal, e.g. `5`; for a throw, the expected message or error class when given */
  expected: string;
  throws: boolean;
  /** the enclosing test's name, when it can be found */
  testName?: string;
  /** the assertion as written (one line, trimmed) */
  text: string;
}

export interface TestCase extends Assertion {
  testFile: string;
  /** the source file that defines `symbol` */
  sourceFile: string;
}

/** Two-argument equality assertions (either order: the call is the actual, the literal the expected). */
const EQUAL =
  /(?<![\w$.>])(?:t\.(?:is|deepEqual)|assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|Equal)|assert_eq!|(?:self\.)?assertEqual|assertEquals|assertSame|\$this->assert(?:Same|Equals)|Assert\.(?:Equal|AreEqual))\s*\(/g;
/** `expect(<call>).toBe(<literal>)` and friends. */
const EXPECT = /(?<![\w$.])expect\s*\(/g;
/** `t.throws(() => <call>)` / `assert.throws(() => <call>)`. */
const THROWS = /(?<![\w$.])(?:t|assert)\.throws\s*\(/g;
/** Python `assert <call> == <literal>`. */
const PY_ASSERT = /^[ \t]*assert[ \t]+(.+?)[ \t]*$/gm;

/** The text between `open` (the index of an opening bracket) and its matching close, skipping strings. */
function balanced(src: string, open: number): { inner: string; end: number } | undefined {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < src.length && i < open + 2000; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === "\\" ? 2 : 1;
      if (j >= src.length) return undefined;
      i = j;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return undefined;
      if (!stack.length) return { inner: src.slice(open + 1, i), end: i };
    }
  }
  return undefined;
}

/** Split at top-level commas (or another separator), ignoring those inside brackets and strings. */
function splitTop(text: string, sep = ","): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\\") j++;
        else if (text[j] === c) {
          i = j;
          break;
        }
      }
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter((s, i, all) => s || i < all.length - 1);
}

const LITERAL_WORDS = new Set(["true", "false", "null", "undefined", "None", "True", "False", "nil", "NaN", "Infinity"]);

/**
 * A value a reader can know without running anything else: strings, numbers, booleans, null, and
 * arrays or objects made only of those. No variables, no calls, no template placeholders.
 */
export function isLiteral(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 120) return false;
  if (/`[^`]*\$\{/.test(t)) return false;
  const rest = t.replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  if (/[()]|=>/.test(rest)) return false;
  for (const m of rest.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const after = rest.slice(m.index! + m[0].length).trimStart();
    if (LITERAL_WORDS.has(m[0]) || after.startsWith(":") || /^=(?!=)/.test(after)) continue; // keys and keyword arguments
    if (/\d/.test(rest.slice(m.index! - 1, m.index!))) continue; // 1e3, 0x1f
    return false;
  }
  return /^[\s\w"'`.,:+\-[\]{}=]*$/.test(rest);
}

/**
 * `name(args)` or `Module.name(args)` / `module::name(args)` with literal arguments, after an
 * optional `await`. A method on a test variable (`parser.parse(x)`) depends on state the question
 * would not show, so only a capitalised or `::` qualifier is accepted.
 */
function plainCall(text: string): { call: string; symbol: string; args: string } | undefined {
  const t = text.trim().replace(/^await\s+/, "");
  const m = /^((?:[A-Z][\w$]*\.|[\w$]+::)*)([A-Za-z_$][\w$]*)\s*\(/.exec(t);
  if (!m) return undefined;
  const b = balanced(t, m[0].length - 1);
  if (!b || b.end !== t.length - 1) return undefined;
  const args = b.inner.trim();
  if (!args || !splitTop(args).every(isLiteral)) return undefined;
  if (["expect", "require", "String", "Number", "Boolean", "Array", "Object", "JSON", "len", "str", "int", "list", "dict"].includes(m[2])) return undefined;
  return { call: t, symbol: m[2], args };
}

const TEST_NAMES = [
  /(?<![\w$.])(?:test|it)(?:\.\w+)*\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g,
  /^\s*(?:async\s+)?def\s+(test\w*)/gm,
  /^\s*(?:#\[test\]\s*)?(?:pub\s+)?fn\s+(\w+)/gm,
  /\bfunc\s+(Test\w+)/g,
  /(?:public\s+)?void\s+(\w+)\s*\(/g,
];

/** Where each test is declared, in order, so an assertion can take the nearest one above it. */
function testNames(src: string): { index: number; name: string }[] {
  return TEST_NAMES.flatMap((re) => [...src.matchAll(re)].map((m) => ({ index: m.index!, name: m[2] ?? m[1] }))).sort((a, b) => a.index - b.index);
}

const lineAt = (src: string, at: number) => src.slice(0, at).split("\n").length;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Plain-case assertions in one test file's source. */
export function parseAssertions(src: string): Assertion[] {
  const out: Assertion[] = [];
  const names = testNames(src);
  const testNameBefore = (at: number) => names.filter((n) => n.index < at).pop()?.name;
  const add = (at: number, end: number, call: ReturnType<typeof plainCall>, expected: string, throws: boolean) => {
    if (!call) return;
    out.push({ line: lineAt(src, at), ...call, expected: expected.trim(), throws, testName: testNameBefore(at), text: oneLine(src.slice(at, end + 1)) });
  };

  for (const m of src.matchAll(EQUAL)) {
    const b = balanced(src, m.index! + m[0].length - 1);
    if (!b) continue;
    let args = splitTop(b.inner);
    if (args.length === 3 && args[0] === "t") args = args.slice(1); // Go testify: assert.Equal(t, want, got)
    if (args.length < 2 || args.length > 3) continue; // a third argument is a message
    const [a, e] = args;
    if (plainCall(a) && isLiteral(e)) add(m.index!, b.end, plainCall(a), e, false);
    else if (plainCall(e) && isLiteral(a)) add(m.index!, b.end, plainCall(e), a, false);
  }

  for (const m of src.matchAll(EXPECT)) {
    const b = balanced(src, m.index! + m[0].length - 1);
    if (!b) continue;
    const tail = /^\s*\.(toBe|toEqual|toStrictEqual|toThrow|toThrowError)\s*\(/.exec(src.slice(b.end + 1));
    if (!tail) continue;
    const m2 = balanced(src, b.end + tail[0].length);
    if (!m2) continue;
    if (tail[1].startsWith("toThrow")) {
      const fn = /^\(\s*\)\s*=>\s*(.+)$/s.exec(b.inner.trim());
      const expected = m2.inner.trim();
      if (fn && (!expected || isLiteral(expected) || /^[A-Z]\w*$/.test(expected))) add(m.index!, m2.end, plainCall(fn[1]), expected, true);
    } else if (isLiteral(m2.inner)) {
      add(m.index!, m2.end, plainCall(b.inner), m2.inner, false);
    }
  }

  for (const m of src.matchAll(THROWS)) {
    const b = balanced(src, m.index! + m[0].length - 1);
    if (!b) continue;
    const fn = /^\(\s*\)\s*=>\s*(.+)$/s.exec(splitTop(b.inner)[0] ?? "");
    if (fn) add(m.index!, b.end, plainCall(fn[1]), "", true);
  }

  for (const m of src.matchAll(PY_ASSERT)) {
    const parts = splitTop(splitTop(m[1])[0] ?? "", "=="); // drop `, "message"`
    if (parts.length !== 2) continue;
    const [a, e] = parts;
    const start = m.index! + m[0].indexOf("assert");
    if (plainCall(a) && isLiteral(e)) add(start, m.index! + m[0].length - 1, plainCall(a), e, false);
  }

  return out.sort((a, b) => a.line - b.line).filter((a, i, all) => i === 0 || a.line !== all[i - 1].line || a.call !== all[i - 1].call);
}

/**
 * Plain-case assertions across the repo's test files whose function is defined in exactly one
 * source file (when several define it, the one whose name the test file mentions).
 */
export function findTestCases(scan: ScanResult): TestCase[] {
  const sources = scan.files.filter((f) => !isTestPath(f.path));
  const out: TestCase[] = [];
  for (const f of scan.files.filter((f) => isTestPath(f.path))) {
    let src: string;
    try {
      src = readFileSync(join(scan.root, f.path), "utf8");
    } catch {
      continue;
    }
    for (const a of parseAssertions(src)) {
      let defs = sources.filter((s) => s.symbols.some((sym) => sym.name === a.symbol));
      if (defs.length > 1) defs = defs.filter((s) => src.includes(basename(s.path).replace(/\.[^.]+$/, "")));
      if (defs.length === 1) out.push({ ...a, testFile: f.path, sourceFile: defs[0].path });
    }
  }
  return out;
}

const TRIVIAL = /^(0|''|""|``|\[\s*\]|\{\s*\}|null|undefined|None|nil)$/;

/**
 * Up to `n` cases, one per function, application code before others: the first case per function
 * whose answer is not an empty or zero value, in the order the tests are written.
 */
export function pickTestCases(cases: TestCase[], n: number, isSecondary: (path: string) => boolean = () => false): TestCase[] {
  const byFn = new Map<string, TestCase[]>();
  for (const c of cases) {
    const key = `${c.sourceFile}\0${c.symbol}`;
    byFn.set(key, [...(byFn.get(key) ?? []), c]);
  }
  const best = [...byFn.values()].map((list) => list.find((c) => c.throws || !TRIVIAL.test(c.expected)) ?? list[0]);
  return best.sort((a, b) => Number(isSecondary(a.sourceFile)) - Number(isSecondary(b.sourceFile))).slice(0, n);
}

/** The test's name, unless it gives the answer away (it contains the expected value). */
function safeName(c: TestCase): string | undefined {
  if (!c.testName) return undefined;
  const bare = c.expected.replace(/^["'`]|["'`]$/g, "");
  return bare && c.testName.toLowerCase().includes(bare.toLowerCase()) ? undefined : c.testName;
}

/** The expected answer, taken from the assertion and naming where it is. */
export function expectedFromCase(c: Assertion & { testFile: string }): string {
  const result = c.throws ? `It throws${c.expected ? ` (${c.expected})` : ""}.` : `It returns \`${c.expected}\`.`;
  return `${result} Asserted in ${c.testFile}:${c.line}: \`${c.text}\``;
}

/** A predict question from a test case; the question shows the input, never the assertion. */
export function testCaseQuestion(c: TestCase): Question {
  const name = safeName(c);
  const from = name ? `from test "${name}" in \`${c.testFile}\`` : `from \`${c.testFile}\``;
  const ask = c.throws ? "What happens?" : "What will the output be?";
  return {
    text: `In \`${c.sourceFile}\`, \`${c.symbol}\` is called with \`${c.args}\` (${from}). ${ask}`,
    file: c.sourceFile,
    symbol: c.symbol,
    kind: "predict",
    expected: expectedFromCase(c),
    fromTest: { file: c.testFile, line: c.line, ...(c.testName ? { name: c.testName } : {}) },
  };
}

/** Re-read the expected answer of a test-based question (for questions stored without it). */
export function expectedFromTest(root: string, q: Question): string | undefined {
  if (!q.fromTest) return undefined;
  try {
    const src = readFileSync(join(root, q.fromTest.file), "utf8");
    const a = parseAssertions(src).find((x) => x.line === q.fromTest!.line && (!q.symbol || x.symbol === q.symbol));
    return a ? expectedFromCase({ ...a, testFile: q.fromTest.file }) : undefined;
  } catch {
    return undefined;
  }
}

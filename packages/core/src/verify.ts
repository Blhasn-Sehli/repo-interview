import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** big-picture (purpose, main parts, design), about specific code, or a prediction of what code does */
export type QuestionKind = "overview" | "code" | "predict";
export const QUESTION_KINDS: readonly QuestionKind[] = ["overview", "code", "predict"];

export interface Question {
  text: string;
  /** file path (relative to repo root) the question cites */
  file: string;
  /** identifier (function/class/const) the question cites, if any */
  symbol?: string;
  kind?: QuestionKind;
  /**
   * predict questions only: the result the cited code gives, worked out from that code alone,
   * quoting in backticks the line(s) it relies on. Graders compare the developer's prediction with it.
   */
  expected?: string;
  /** predict questions taken from a test: where the assertion that gives `expected` is */
  fromTest?: { file: string; line: number; name?: string };
}

/** Which fair-mode rule rescued a citation the strict check rejected. */
export type FairRule = "path-suffix" | "qualified-symbol";

export interface Verdict {
  /** the question, with its file resolved to the full repo path when a fair rule did that */
  question: Question;
  ok: boolean;
  reason?: string;
  rule?: FairRule;
}

export interface VerifyOptions {
  /**
   * strict: the file path and the symbol text must appear exactly as cited.
   * fair: also accept a path given without its folders when exactly one repo file ends with it,
   * and `Class::method` / `Class.method` when every part appears in the file.
   */
  mode?: "strict" | "fair";
  /** repo-relative paths, needed by fair mode to resolve folder-less paths */
  files?: string[];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const appears = (src: string, word: string) => new RegExp(`(?<![\\w$])${escape(word)}(?![\\w$])`).test(src);

const squash = (s: string) => s.replace(/\s+/g, "");

/**
 * A predict question must carry its expected answer, and that answer must quote (in backticks) at
 * least one piece of code that really is in the cited file: the "name the lines it relies on" rule,
 * checked, so an expectation built on invented code is dropped like an invented symbol.
 */
function predictProblem(src: string, q: Question, root: string): string | undefined {
  if (q.kind !== "predict") return undefined;
  if (!q.expected?.trim()) return "predict question without an expected answer";
  if (/^\W*unsure\b/i.test(q.expected)) return "the model was unsure of the expected answer";
  if (q.fromTest) {
    // The expected answer quotes the test's assertion, so check the quote against the test file.
    if (!existsSync(join(root, q.fromTest.file))) return `test file not found: ${q.fromTest.file}`;
    src = readFileSync(join(root, q.fromTest.file), "utf8");
  }
  const code = squash(src);
  // A bare name such as `Title` is not a line of code: in a real run a small model "quoted" field
  // names to back answers about a field's purpose. Ask for something with an operator or call in it.
  const quotes = [...q.expected.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((s) => /[^\w\s$.]/.test(s) && squash(s).length >= 6).map(squash);
  if (!quotes.some((s) => code.includes(s))) return "expected answer quotes no code from the cited file";
  return undefined;
}

/** Drop questions that cite files or symbols that do not exist (hallucination guard). */
export function verifyQuestions(root: string, questions: Question[], opts: VerifyOptions = {}): Verdict[] {
  const fair = opts.mode === "fair";
  return questions.map((question): Verdict => {
    let rule: FairRule | undefined;
    let file = question.file;

    if (!existsSync(join(root, file))) {
      if (!fair) return { question, ok: false, reason: `file not found: ${file}` };
      const suffix = "/" + file.replace(/^\.?\/+/, "");
      const matches = (opts.files ?? []).filter((f) => ("/" + f).endsWith(suffix));
      if (matches.length !== 1) {
        const note = matches.length > 1 ? ` (${matches.length} files match)` : "";
        return { question, ok: false, reason: `file not found: ${file}${note}` };
      }
      file = matches[0];
      rule = "path-suffix";
    }

    // Read only when needed: a question without a symbol may cite a folder.
    const src = question.symbol || question.kind === "predict" ? readFileSync(join(root, file), "utf8") : "";
    if (question.symbol) {
      if (!appears(src, question.symbol)) {
        const parts = question.symbol.split(/::|->|\.|#/).filter(Boolean);
        if (!fair || parts.length < 2 || !parts.every((p) => appears(src, p))) {
          return { question, ok: false, reason: `symbol not found: ${question.symbol}` };
        }
        rule ??= "qualified-symbol";
      }
    }

    const problem = predictProblem(src, question, root);
    if (problem) return { question, ok: false, reason: problem };

    return { question: file === question.file ? question : { ...question, file }, ok: true, rule };
  });
}

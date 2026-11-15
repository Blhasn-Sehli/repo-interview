import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPrompt,
  diffKindMix,
  findTestCases,
  generateDiffQuestions,
  generateQuestions,
  isLiteral,
  kindMix,
  parseAssertions,
  parseKinds,
  parseQuestions,
  readQuestionsFromComment,
  renderPrComment,
  renderReport,
  scanRepo,
  scoreAnswer,
  testCaseQuestion,
  verifyQuestions,
  type CompletionRequest,
  type ModelProvider,
  type Question,
} from "../src/index.js";

const SIZE_SRC = `export function getBodySize(body?: string | null): number {
  if (body === undefined || body === null) {
    return 0;
  }
  return new TextEncoder().encode(body).byteLength;
}
`;
const SIZE_TEST = `import test from 'ava';
import {getBodySize} from '../source/utils/body-size.js';

test('null body', t => {
  t.is(getBodySize(null), 0);
});

test('string body is counted in UTF-8 bytes', t => {
  t.is(getBodySize('hello'), 5);
  t.is(getBodySize(body), 3);
});
`;

/** A small repo: one source file and an ava test with plain cases. */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "ri-predict-"));
  mkdirSync(join(root, "source", "utils"), { recursive: true });
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "source", "utils", "body-size.ts"), SIZE_SRC);
  writeFileSync(join(root, "test", "body-size.ts"), SIZE_TEST);
  return root;
}

const recording = (reply: string) => {
  const seen: CompletionRequest[] = [];
  const provider: ModelProvider = { id: "stub", complete: async (req) => (seen.push(req), reply) };
  return { provider, seen };
};

describe("kind mix", () => {
  it("defaults to 3 big-picture, 3 code and 2 predict out of 8, and keeps the total for any count", () => {
    expect(kindMix(8)).toEqual({ overview: 3, code: 3, predict: 2 });
    for (const n of [1, 2, 3, 5, 8, 13]) {
      const m = kindMix(n);
      expect(m.overview + m.code + m.predict).toBe(n);
    }
  });

  it("gives a left-out kind's share to the others", () => {
    expect(kindMix(8, { kinds: ["overview", "code"] })).toEqual({ overview: 3, code: 5, predict: 0 });
    expect(kindMix(8, { kinds: ["code", "predict"] })).toEqual({ overview: 0, code: 6, predict: 2 });
    expect(kindMix(8, { kinds: ["predict"] })).toEqual({ overview: 0, code: 0, predict: 8 });
    expect(kindMix(8, { predict: 4, overview: 1 })).toEqual({ overview: 1, code: 3, predict: 4 });
  });

  it("asks a pull request 1 big-picture, 1 code and 1 predict question", () => {
    expect(diffKindMix(3)).toEqual({ overview: 1, code: 1, predict: 1 });
    expect(diffKindMix(3, ["overview", "code"])).toEqual({ overview: 1, code: 2, predict: 0 });
    expect(diffKindMix(1)).toEqual({ overview: 0, code: 1, predict: 0 });
  });

  it("parses --kinds and rejects unknown kinds", () => {
    expect(parseKinds("overview, predict,predict")).toEqual(["overview", "predict"]);
    expect(() => parseKinds("overview,guess")).toThrow(/unknown question kind "guess"/);
    expect(() => parseKinds(" , ")).toThrow(/at least one/);
  });
});

describe("predict questions from the model", () => {
  it("parses the predict list with its expected answer", () => {
    const raw = JSON.stringify({
      overview: [],
      code: [],
      predict: [{ question: "What does f return for 2?", file: "a.ts", symbol: "f", expected: "4, because `return n * 2`" }],
    });
    expect(parseQuestions(raw)).toEqual([{ text: "What does f return for 2?", file: "a.ts", symbol: "f", kind: "predict", expected: "4, because `return n * 2`" }]);
  });

  it("asks for predict questions in the prompt and schema, with the rule about certain results", () => {
    const { system, prompt, schema } = buildPrompt(scanRepo(repo()));
    expect(prompt).toMatch(/Write 8 questions: 3 big-picture, 3 about specific code and 2 predict\./);
    expect(system).toMatch(/kind "predict"/);
    expect(system).toMatch(/quoting in backticks/);
    expect(system).toMatch(/never when it depends on the network/);
    expect(schema).toMatchObject({ properties: { predict: { minItems: 2, maxItems: 2, items: { required: ["question", "file", "symbol", "expected"] } } } });
  });

  it("is dropped by the verifier when its code does not exist or its expected answer quotes no real code", () => {
    const root = repo();
    const file = "source/utils/body-size.ts";
    const verdicts = verifyQuestions(root, [
      { text: "?", file, symbol: "getBodySize", kind: "predict", expected: "0, because `return 0;`" },
      { text: "?", file, symbol: "ghostSize", kind: "predict", expected: "0, because `return 0;`" },
      { text: "?", file: "source/ghost.ts", symbol: "getBodySize", kind: "predict", expected: "0, because `return 0;`" },
      { text: "?", file, symbol: "getBodySize", kind: "predict", expected: "1, because `return body.length + 1;`" },
      { text: "?", file, symbol: "getBodySize", kind: "predict" },
      { text: "?", file, symbol: "getBodySize", kind: "predict", expected: "unsure" },
      { text: "?", file, symbol: "getBodySize", kind: "predict", expected: "The `body` field holds the body." },
    ]);
    expect(verdicts.map((v) => v.reason)).toEqual([
      undefined,
      "symbol not found: ghostSize",
      "file not found: source/ghost.ts",
      "expected answer quotes no code from the cited file",
      "predict question without an expected answer",
      "the model was unsure of the expected answer",
      "expected answer quotes no code from the cited file",
    ]);
  });
});

describe("predict questions from tests", () => {
  it("finds plain assertions in several test styles, with the literal on either side", () => {
    const js = parseAssertions(`
it('adds', () => {
  expect(add(2, 3)).toBe(5);
  expect(() => parse('')).toThrow('empty');
  expect(add(x, 1)).toBe(2);
  assert.strictEqual(slug('A B'), 'a-b');
});`);
    expect(js.map((a) => [a.call, a.expected, a.throws, a.testName])).toEqual([
      ["add(2, 3)", "5", false, "adds"],
      ["parse('')", "'empty'", true, "adds"],
      ["slug('A B')", "'a-b'", false, "adds"],
    ]);
    const py = parseAssertions(`def test_ratio():\n    assert ratio(1, 4) == 0.25, "quarter"\n    self.assertEqual(clamp(5, 0, 3), 3)\n`);
    expect(py.map((a) => [a.call, a.expected, a.testName])).toEqual([
      ["ratio(1, 4)", "0.25", "test_ratio"],
      ["clamp(5, 0, 3)", "3", "test_ratio"],
    ]);
    const junit = parseAssertions(`@Test void trims() {\n  assertEquals("a", Strings.trim(" a "));\n}`);
    expect(junit.map((a) => [a.call, a.symbol, a.expected])).toEqual([['Strings.trim(" a ")', "trim", '"a"']]);
  });

  it("accepts only literal inputs and answers", () => {
    expect(isLiteral("'hello'")).toBe(true);
    expect(isLiteral("{a: 1, b: [true, null]}")).toBe(true);
    expect(isLiteral("1e3")).toBe(true);
    expect(isLiteral("server.url")).toBe(false);
    expect(isLiteral("new Blob(['x'])")).toBe(false);
    expect(isLiteral("`${x}`")).toBe(false);
  });

  it("turns a test case into a question that hides the assertion, with the expected answer from the test", () => {
    const cases = findTestCases(scanRepo(repo()));
    expect(cases.map((c) => [c.call, c.sourceFile, c.testFile])).toEqual([
      ["getBodySize(null)", "source/utils/body-size.ts", "test/body-size.ts"],
      ["getBodySize('hello')", "source/utils/body-size.ts", "test/body-size.ts"],
    ]);
    const q = testCaseQuestion(cases[1]);
    expect(q).toMatchObject({ file: "source/utils/body-size.ts", symbol: "getBodySize", kind: "predict", fromTest: { file: "test/body-size.ts", line: 9 } });
    expect(q.text).toBe(
      'In `source/utils/body-size.ts`, `getBodySize` is called with `\'hello\'` (from test "string body is counted in UTF-8 bytes" in `test/body-size.ts`). What will the output be?',
    );
    expect(q.text).not.toContain("5");
    expect(q.expected).toBe("It returns `5`. Asserted in test/body-size.ts:9: `t.is(getBodySize('hello'), 5)`");
  });

  it("leaves out a test name that gives the answer away", () => {
    const [c] = parseAssertions(`test('returns 42 for the answer', t => {\n  t.is(answer('life'), 42);\n});`);
    const q = testCaseQuestion({ ...c, testFile: "t.test.ts", sourceFile: "a.ts" });
    expect(q.text).toBe("In `a.ts`, `answer` is called with `'life'` (from `t.test.ts`). What will the output be?");
  });

  it("is dropped when its test file or its cited code does not exist", () => {
    const root = repo();
    const [c] = findTestCases(scanRepo(root)).slice(1);
    const q = testCaseQuestion(c);
    const [ok, noTest, noSymbol] = verifyQuestions(root, [
      q,
      { ...q, fromTest: { file: "test/gone.ts", line: 9 } },
      { ...q, symbol: "getBodyLength" },
    ]);
    expect(ok.ok).toBe(true);
    expect(noTest.reason).toBe("test file not found: test/gone.ts");
    expect(noSymbol.reason).toBe("symbol not found: getBodyLength");
  });

  it("with tests+model, the model is asked only for the predict questions the tests cannot supply", async () => {
    const { provider, seen } = recording("{}");
    await generateQuestions(scanRepo(repo()), provider, { count: 8, predict: 3, predictFrom: "tests+model" });
    expect(seen[0].prompt).toMatch(/Write 7 questions: 3 big-picture, 2 about specific code and 2 predict\./);
  });

  it("is preferred: the test-based question is kept and the model is not asked for predictions", async () => {
    const { provider, seen } = recording(
      JSON.stringify({
        overview: [{ question: "What is it for?", file: "source/utils/body-size.ts" }],
        code: [{ question: "Why bytes?", file: "source/utils/body-size.ts", symbol: "getBodySize" }],
        predict: [],
      }),
    );
    const result = await generateQuestions(scanRepo(repo()), provider, { count: 3, overview: 1, predict: 1 });
    expect(seen[0].prompt).toMatch(/Write 2 questions: 1 big-picture and 1 about specific code\./);
    expect(result.fromTests).toBe(1);
    // The test-based question wins the shared symbol; kinds stay in order.
    expect(result.kept.map((q) => q.kind)).toEqual(["overview", "predict"]);
    expect(result.kept[1].fromTest).toEqual({ file: "test/body-size.ts", line: 9, name: "string body is counted in UTF-8 bytes" });
  });

  it("by default, never asks the model for predictions: missing ones become code questions", async () => {
    const root = mkdtempSync(join(tmpdir(), "ri-notests-"));
    writeFileSync(join(root, "a.ts"), "export function f(n: number) {\n  return n * 2;\n}\n");
    const { provider, seen } = recording("{}");
    await generateQuestions(scanRepo(root), provider);
    expect(seen[0].prompt).toMatch(/Write 8 questions: 3 big-picture and 5 about specific code\./);
    expect(seen[0].system).not.toMatch(/predict/);
  });

  it("asks a pull request about a test of the changed code", async () => {
    const diff = `diff --git a/source/utils/body-size.ts b/source/utils/body-size.ts\n--- a/source/utils/body-size.ts\n+++ b/source/utils/body-size.ts\n@@ -1,3 +1,3 @@\n export function getBodySize(body?: string | null): number {\n-  if (body === undefined) {\n+  if (body === undefined || body === null) {\n     return 0;\n`;
    const { provider, seen } = recording(JSON.stringify({ overview: [{ question: "Why?", file: "source/utils/body-size.ts" }], code: [{ question: "How?", file: "source/utils/body-size.ts" }] }));
    const result = await generateDiffQuestions(scanRepo(repo()), diff, provider);
    expect(seen[0].prompt).toMatch(/Write 2 questions: 1 about what this change adds and why, and 1 about specific code\./);
    expect(result.kept.map((q) => q.kind)).toEqual(["overview", "code", "predict"]);
  });
});

describe("grading a prediction", () => {
  const root = repo();
  const q: Question = {
    text: "What does getBodySize return for null?",
    file: "source/utils/body-size.ts",
    symbol: "getBodySize",
    kind: "predict",
    expected: "0, because `return 0;`",
  };

  it("sends the expected answer and grades on the result", async () => {
    const { provider, seen } = recording(JSON.stringify({ score: 3, feedback: "Right." }));
    await scoreAnswer(root, q, "zero", provider);
    expect(seen[0].prompt).toContain("Expected answer (worked out from the code):\n0, because `return 0;`");
    expect(seen[0].system).toMatch(/prediction/);
    expect(seen[0].system).toMatch(/trust the code/);
  });

  it("re-reads a test-based expected answer that was not stored (as in a PR comment)", async () => {
    const [c] = findTestCases(scanRepo(root)).slice(1);
    const { expected: _hidden, ...stored } = testCaseQuestion(c);
    const { provider, seen } = recording(JSON.stringify({ score: 3, feedback: "Right." }));
    await scoreAnswer(root, stored, "5", provider);
    expect(seen[0].prompt).toContain("Expected answer (from the project's test):\nIt returns `5`.");
  });

  it("is labelled [predict] in the report, with the expected answer", () => {
    const md = renderReport("r", [{ question: q, answer: "zero", score: 3, feedback: "Right." }]);
    expect(md).toContain("### 1. [predict] What does getBodySize return for null?");
    expect(md).toContain("**Expected (worked out from the code):** 0, because `return 0;`");
  });

  it("keeps the expected answer out of a PR comment, but keeps where its test is", () => {
    const [c] = findTestCases(scanRepo(root)).slice(1);
    const tq = testCaseQuestion(c);
    const body = renderPrComment({ kept: [tq], dropped: [], asked: 1, strictKept: 1, fairKept: 1, rescued: [] }, { model: "m" });
    expect(body).toContain("**[predict]**");
    expect(Buffer.from(body.split("repo-interview:questions ")[1].split(" -->")[0], "base64").toString()).not.toContain("Asserted");
    expect(readQuestionsFromComment(body)[0]).toMatchObject({ kind: "predict", fromTest: { file: "test/body-size.ts", line: 9 } });
    expect(readQuestionsFromComment(body)[0].expected).toBeUndefined();
  });
});

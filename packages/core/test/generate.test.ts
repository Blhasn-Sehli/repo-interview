import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPrompt,
  generateQuestions,
  ollama,
  openAICompatible,
  parseQuestions,
  RecordedProvider,
  scanRepo,
  type ModelProvider,
} from "../src/index.js";

const stub = (response: string): ModelProvider => ({ id: "stub", complete: async () => response });

describe("parseQuestions", () => {
  it("accepts a bare JSON array or one wrapped in a code fence", () => {
    const q = [{ text: "Why?", file: "a.ts", symbol: "f" }];
    expect(parseQuestions(JSON.stringify(q))).toEqual(q);
    expect(parseQuestions("Here:\n```json\n" + JSON.stringify(q) + "\n```")).toEqual(q);
  });
  it("reads separate overview and code lists and labels each question", () => {
    const raw = JSON.stringify({ overview: [{ text: "What is it for?", file: "README.md" }], code: [{ text: "How?", file: "a.ts", symbol: "f" }] });
    expect(parseQuestions(raw)).toEqual([
      { text: "What is it for?", file: "README.md", kind: "overview" },
      { text: "How?", file: "a.ts", symbol: "f", kind: "code" },
    ]);
  });

  it("accepts a `question` field, and treats symbol 'none' as no symbol", () => {
    const raw = JSON.stringify({ overview: [{ question: "Why?", file: "README.md", symbol: "none" }], code: [] });
    expect(parseQuestions(raw)).toEqual([{ text: "Why?", file: "README.md", kind: "overview" }]);
  });

  it("keeps a valid kind and ignores an unknown one", () => {
    expect(parseQuestions('[{"text":"a","file":"x","kind":"overview"},{"text":"b","file":"x","kind":"weird"}]')).toEqual([
      { text: "a", file: "x", kind: "overview" },
      { text: "b", file: "x" },
    ]);
  });

  it("drops entries without text or file", () => {
    expect(parseQuestions('[{"text":"x"},{"file":"a"},{"text":"ok","file":"a.ts"}]')).toEqual([
      { text: "ok", file: "a.ts" },
    ]);
  });
});

describe("buildPrompt", () => {
  const root = mkdtempSync(join(tmpdir(), "ri-prompt-"));
  writeFileSync(join(root, "a.ts"), "export function retry(n: number) {\n  return n * 2; // backoff\n}\n");
  writeFileSync(join(root, "b.ts"), "export const big = () => 1;\n" + "// filler\n".repeat(400));

  it("includes code excerpts around cited symbols, labelled with path and line", () => {
    const { prompt } = buildPrompt(scanRepo(root));
    expect(prompt).toContain("a.ts:1");
    expect(prompt).toContain("return n * 2; // backoff");
  });

  it("asks for a JSON schema so providers that support it can enforce the shape", () => {
    expect(buildPrompt(scanRepo(root), { kinds: ["overview", "code"] }).schema).toMatchObject({ type: "object", required: ["overview", "code"] });
    expect(buildPrompt(scanRepo(root)).schema).toMatchObject({ type: "object", required: ["overview", "code", "predict"] });
  });

  it("shows source files before tests, scripts and seed files", () => {
    const r = mkdtempSync(join(tmpdir(), "ri-tests-"));
    mkdirSync(join(r, "test"));
    mkdirSync(join(r, "scripts"));
    writeFileSync(join(r, "test", "a.test.ts"), "function t1() {}\nfunction t2() {}\nfunction t3() {}\n");
    writeFileSync(join(r, "scripts", "seed-demo-data.ts"), "function s1() {}\nfunction s2() {}\nfunction s3() {}\n");
    writeFileSync(join(r, "core.ts"), "export function run() {}\n");
    const { prompt } = buildPrompt(scanRepo(r));
    expect(prompt.indexOf("core.ts")).toBeLessThan(prompt.indexOf("test/a.test.ts"));
    expect(prompt.indexOf("core.ts")).toBeLessThan(prompt.indexOf("scripts/seed-demo-data.ts"));
  });

  it("mixes big-picture and code questions, about 40% big-picture by default", () => {
    expect(buildPrompt(scanRepo(root), { kinds: ["overview", "code"] }).prompt).toMatch(/Write 8 questions: 3 big-picture and 5 about specific code/);
    expect(buildPrompt(scanRepo(root), { count: 5, overview: 0, kinds: ["overview", "code"] }).prompt).toMatch(/Write 5 questions: 0 big-picture and 5 about specific code/);
  });

  it("shows the README so big-picture questions know what the project is for, and lets them cite it", () => {
    const r = mkdtempSync(join(tmpdir(), "ri-readme-"));
    writeFileSync(join(r, "README.md"), "# Auction house\n\nLive bidding on artworks.\n");
    writeFileSync(join(r, "core.ts"), "export function run() {}\n");
    const { prompt, schema } = buildPrompt(scanRepo(r), { kinds: ["overview", "code"] });
    expect(prompt).toContain("Live bidding on artworks.");
    expect(prompt).toMatch(/Project files: README\.md/);
    expect(schema).toMatchObject({
      required: ["overview", "code"],
      properties: { overview: { minItems: 3, maxItems: 3 }, code: { minItems: 5, maxItems: 5 } },
    });
  });

  it("tells the model to avoid trivia and repeated symbols", () => {
    const { system } = buildPrompt(scanRepo(root));
    expect(system).toMatch(/trivia/);
    expect(system).toMatch(/at most once/);
  });

  it("keeps excerpts within the character budget", () => {
    const { prompt } = buildPrompt(scanRepo(root), { maxExcerptChars: 60 });
    expect(prompt).toContain("a.ts (typescript): retry");
    expect(prompt).not.toContain("// filler");
  });
});

describe("generateQuestions", () => {
  const root = mkdtempSync(join(tmpdir(), "ri-gen-"));
  writeFileSync(join(root, "a.ts"), "export function retry() {}\n");

  it("keeps verified questions and reports dropped ones", async () => {
    const provider = stub(
      JSON.stringify([
        { text: "Why does retry exist?", file: "a.ts", symbol: "retry" },
        { text: "Explain ghost", file: "a.ts", symbol: "ghost" },
        { text: "Explain b", file: "b.ts" },
      ]),
    );
    const { kept, dropped } = await generateQuestions(scanRepo(root), provider, { count: 3 });
    expect(kept.map((q) => q.symbol)).toEqual(["retry"]);
    expect(dropped.map((v) => v.reason)).toEqual(["symbol not found: ghost", "file not found: b.ts"]);
  });

  it("shows one question per cited symbol, without changing the counts", async () => {
    const provider = stub(
      JSON.stringify([
        { text: "Why retry?", file: "a.ts", symbol: "retry" },
        { text: "Why retry again?", file: "a.ts", symbol: "retry" },
      ]),
    );
    const result = await generateQuestions(scanRepo(root), provider);
    expect(result.kept.map((q) => q.text)).toEqual(["Why retry?"]);
    expect(result).toMatchObject({ asked: 2, strictKept: 2, fairKept: 2 });
  });
});

describe("RecordedProvider", () => {
  it("records a response, then replays it offline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ri-rec-"));
    const req = { system: "s", prompt: "p" };
    const recorder = new RecordedProvider(dir, stub("hello"));
    expect(await recorder.complete(req)).toBe("hello");
    expect(readdirSync(dir)).toHaveLength(1);

    const replay = new RecordedProvider(dir);
    expect(await replay.complete(req)).toBe("hello");
    await expect(replay.complete({ system: "s", prompt: "other" })).rejects.toThrow(/no recording/);
  });

  it("keeps a separate recording per run, and run 1 matches recordings made before runs existed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ri-runs-"));
    const req = { system: "s", prompt: "p" };
    await new RecordedProvider(dir, stub("first")).complete(req);
    await new RecordedProvider(dir, stub("second"), { run: 2 }).complete(req);
    expect(readdirSync(dir)).toHaveLength(2);
    expect(await new RecordedProvider(dir, undefined, { run: 1 }).complete(req)).toBe("first");
    expect(await new RecordedProvider(dir, undefined, { run: 2 }).complete(req)).toBe("second");
  });
});

describe("ollama", () => {
  it("uses the native chat API with a context window large enough for the prompt", async () => {
    let seen: { url: string; body: any } | undefined;
    const fetchStub = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ message: { content: "hi" } }));
    }) as typeof fetch;
    const p = ollama({ model: "qwen", fetch: fetchStub });
    expect(await p.complete({ system: "s", prompt: "p" })).toBe("hi");
    expect(seen!.url).toBe("http://localhost:11434/api/chat");
    expect(seen!.body).toMatchObject({ model: "qwen", stream: false, options: { num_ctx: 16384, num_predict: 2048 } });
    expect(seen!.body.format).toBeUndefined();
  });

  it("passes a requested JSON schema as Ollama's format", async () => {
    let body: any;
    const fetchStub = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ message: { content: "{}" } }));
    }) as typeof fetch;
    const schema = { type: "object" };
    await ollama({ model: "qwen", fetch: fetchStub }).complete({ system: "s", prompt: "p", schema });
    expect(body.format).toEqual(schema);
  });
});

describe("openAICompatible", () => {
  it("posts a chat completion and returns the message text", async () => {
    let seen: { url: string; body: any; auth?: string } | undefined;
    const fetchStub = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      seen = { url, body: JSON.parse(String(init.body)), auth: headers.authorization };
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }));
    }) as typeof fetch;
    const p = openAICompatible({ baseURL: "http://localhost:11434/v1/", model: "qwen", apiKey: "k", fetch: fetchStub });
    expect(await p.complete({ system: "s", prompt: "p" })).toBe("hi");
    expect(seen!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(seen!.body.messages).toEqual([
      { role: "system", content: "s" },
      { role: "user", content: "p" },
    ]);
    expect(seen!.auth).toBe("Bearer k");
  });
});

import { parseKinds, type DiffQuestionOptions, type GenerateOptions } from "@repo-interview/core";

export type CliValues = Record<string, string | boolean | undefined>;

/** A whole number from an option, or undefined when the option is absent; nonsense like "abc" is an error. */
export function wholeNumber(name: string, value: string | boolean | undefined, min: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new Error(`--${name} must be a whole number of at least ${min}, got "${value}"`);
  return n;
}

/** `--kinds overview,code,predict`, or undefined (all three) when absent. */
function kinds(values: CliValues) {
  if (values.kinds === undefined) return undefined;
  if (typeof values.kinds !== "string") throw new Error("--kinds needs a value, e.g. --kinds overview,code");
  return parseKinds(values.kinds);
}

/** `--predict-from tests` (default) or `tests+model`. */
function predictFrom(values: CliValues): "tests" | "tests+model" | undefined {
  const v = values["predict-from"];
  if (v === undefined) return undefined;
  if (v === "tests" || v === "tests+model") return v;
  throw new Error(`--predict-from must be tests or tests+model, got "${v}"`);
}

/** Options for `questions` and `interview`: --count, --overview, --predict, --kinds and --predict-from. */
export function genOpts(values: CliValues): GenerateOptions {
  const count = wholeNumber("count", values.count, 1);
  const overview = wholeNumber("overview", values.overview, 0);
  const predict = wholeNumber("predict", values.predict, 0);
  const chosen = kinds(values);
  const total = count ?? 8;
  if (overview !== undefined && overview > total) throw new Error(`--overview (${overview}) cannot be more than --count (${total})`);
  if (predict !== undefined && (overview ?? 0) + predict > total) throw new Error(`--overview plus --predict (${(overview ?? 0) + predict}) cannot be more than --count (${total})`);
  if (chosen && overview && !chosen.includes("overview")) throw new Error("--overview needs overview in --kinds");
  if (chosen && predict && !chosen.includes("predict")) throw new Error("--predict needs predict in --kinds");
  return { count, overview, predict, kinds: chosen, predictFrom: predictFrom(values) };
}

/** Options for `pr`: --count, --kinds and --predict-from. */
export function prOpts(values: CliValues): DiffQuestionOptions {
  return { count: wholeNumber("count", values.count, 1), kinds: kinds(values), predictFrom: predictFrom(values) };
}

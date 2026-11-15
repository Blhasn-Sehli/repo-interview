import { describe, expect, it } from "vitest";
import { genOpts, prOpts } from "../src/options.js";

describe("CLI question options", () => {
  it("passes --kinds, --predict and --predict-from through", () => {
    expect(genOpts({ kinds: "overview,code,predict", count: "8", predict: "2", "predict-from": "tests" })).toEqual({
      count: 8,
      overview: undefined,
      predict: 2,
      kinds: ["overview", "code", "predict"],
      predictFrom: "tests",
    });
    expect(genOpts({})).toEqual({ count: undefined, overview: undefined, predict: undefined, kinds: undefined, predictFrom: undefined });
    expect(prOpts({ kinds: "code,predict" })).toEqual({ count: undefined, kinds: ["code", "predict"], predictFrom: undefined });
  });

  it("rejects an unknown kind, counts that do not fit and options for kinds left out", () => {
    expect(() => genOpts({ kinds: "overview,tricks" })).toThrow(/unknown question kind "tricks"/);
    expect(() => genOpts({ count: "4", overview: "2", predict: "3" })).toThrow(/cannot be more than --count \(4\)/);
    expect(() => genOpts({ kinds: "overview,code", predict: "2" })).toThrow(/--predict needs predict in --kinds/);
    expect(() => genOpts({ kinds: "code", overview: "1" })).toThrow(/--overview needs overview in --kinds/);
    expect(() => genOpts({ "predict-from": "model" })).toThrow(/--predict-from must be tests or tests\+model/);
  });
});

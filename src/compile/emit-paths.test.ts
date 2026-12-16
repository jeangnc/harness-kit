import { test } from "node:test";
import { equal } from "node:assert/strict";

import { isEvalData, unemittedSegment } from "./emit-paths.js";

test("unemittedSegment, for a path with a dot-prefixed segment, names that segment", () => {
  equal(unemittedSegment(".fragments/foo.md"), ".fragments");
});

test("unemittedSegment, for a dot-prefixed segment nested deeper in the path, names that segment", () => {
  equal(unemittedSegment("shared/.internal/foo.md"), ".internal");
});

test("unemittedSegment, for a relative-nav path into a dot-dir, names the dot-dir", () => {
  equal(unemittedSegment("./.fragments/foo.md"), ".fragments");
});

test("unemittedSegment, for a passthrough dotfile, returns undefined", () => {
  equal(unemittedSegment(".mcp.json"), undefined);
});

test("unemittedSegment, for a clean path, returns undefined", () => {
  equal(unemittedSegment("shared/x.md"), undefined);
});

test("unemittedSegment, for relative-nav segments only, returns undefined", () => {
  equal(unemittedSegment("./shared/x.md"), undefined);
  equal(unemittedSegment("../../principles.md"), undefined);
});

test("isEvalData, for a path under the evals dir, returns true", () => {
  equal(isEvalData("evals/case/prompt.md"), true);
});

test("isEvalData, for a path that only nests an evals dir, returns false", () => {
  equal(isEvalData("skills/evals/SKILL.md"), false);
});

test("isEvalData, for a file named like the evals dir, returns false", () => {
  equal(isEvalData("evals.md"), false);
});

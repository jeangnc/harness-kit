import { test } from "node:test";
import { strict as assert } from "node:assert";

import { commaSeparated } from "./parse.js";

test("commaSeparated, given undefined, returns nothing", () => {
  assert.deepEqual(commaSeparated(undefined), []);
});

test("commaSeparated, given an empty string, returns nothing", () => {
  assert.deepEqual(commaSeparated(""), []);
});

test("commaSeparated trims surrounding whitespace from each entry", () => {
  assert.deepEqual(commaSeparated(" docs , README.md "), ["docs", "README.md"]);
});

test("commaSeparated drops empty entries left by stray commas", () => {
  assert.deepEqual(commaSeparated("docs,,README.md,"), ["docs", "README.md"]);
});

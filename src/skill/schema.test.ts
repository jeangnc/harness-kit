import { test } from "node:test";
import { equal, match } from "node:assert/strict";

import { SkillSchema, CompanionSchema } from "./schema.js";

function parseSkill(frontmatter: unknown): ReturnType<typeof SkillSchema.safeParse> {
  return SkillSchema.safeParse(frontmatter);
}

test("SkillSchema rejects duplicate companion files", () => {
  const result = parseSkill({
    name: "bar",
    description: "duplicate-companions test",
    companions: [
      { file: "a.md", summary: "first" },
      { file: "a.md", summary: "second" },
    ],
  });
  equal(result.success, false);
  if (!result.success) {
    match(result.error.issues.map((i) => i.message).join(" | "), /unique|duplicate/i);
  }
});

test("SkillSchema accepts a single companion file", () => {
  const result = parseSkill({
    name: "bar",
    description: "single-companion test",
    companions: [{ file: "a.md", summary: "only" }],
  });
  equal(result.success, true);
});

test("CompanionSchema rejects body.md as a companion filename", () => {
  const result = CompanionSchema.safeParse({ file: "body.md", summary: "nope" });
  equal(result.success, false);
});

test("CompanionSchema rejects SKILL.md as a companion filename", () => {
  const result = CompanionSchema.safeParse({ file: "SKILL.md", summary: "nope" });
  equal(result.success, false);
});

test("SkillSchema accepts when_to_use, user-invocable and argument-hint", () => {
  const result = parseSkill({
    name: "bar",
    description: "Ships a change.",
    when_to_use: 'Use for "ship this". Not for reviews.',
    "user-invocable": false,
    "argument-hint": "<ticket>",
  });
  equal(result.success, true);
});

test("SkillSchema rejects a multi-line when_to_use", () => {
  const result = parseSkill({
    name: "bar",
    description: "Ships a change.",
    when_to_use: "line one\nline two",
  });
  equal(result.success, false);
});

test("SkillSchema rejects a non-boolean user-invocable", () => {
  const result = parseSkill({
    name: "bar",
    description: "Ships a change.",
    "user-invocable": "no",
  });
  equal(result.success, false);
});

test("SkillSchema rejects description and when_to_use that exceed 1024 characters together", () => {
  const result = parseSkill({
    name: "bar",
    description: "d".repeat(600),
    when_to_use: "w".repeat(424),
  });
  equal(result.success, false);
  if (!result.success) {
    match(result.error.issues.map((issue) => issue.message).join(" | "), /together/);
  }
});

test("SkillSchema accepts description and when_to_use that total exactly 1024 characters once joined", () => {
  const result = parseSkill({
    name: "bar",
    description: "d".repeat(600),
    when_to_use: "w".repeat(423),
  });
  equal(result.success, true);
});

test("SkillSchema still rejects an unknown frontmatter key", () => {
  const result = parseSkill({
    name: "bar",
    description: "Ships a change.",
    paths: ["src/**"],
  });
  equal(result.success, false);
});

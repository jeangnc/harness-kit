import { test } from "node:test";
import { deepEqual, equal, match } from "node:assert/strict";

import { parsePlaceholders, substitute, type ValidatorRegistry } from "./tokens.js";

test("parsePlaceholders extracts a single prefixed placeholder", () => {
  const tokens = parsePlaceholders("see {{skill:dev-tools:ruby}} for more");
  equal(tokens.length, 1);
  equal(tokens[0]!.prefix, "skill");
  equal(tokens[0]!.value, "dev-tools:ruby");
  equal(tokens[0]!.raw, "{{skill:dev-tools:ruby}}");
});

test("parsePlaceholders extracts a bare placeholder (no value)", () => {
  const tokens = parsePlaceholders("body\n\n{{companions}}\n\nmore");
  equal(tokens.length, 1);
  equal(tokens[0]!.prefix, "companions");
  equal(tokens[0]!.value, null);
});

test("parsePlaceholders extracts multiple placeholders in order", () => {
  const tokens = parsePlaceholders("a {{skill:foo:bar}} b {{ref:./x.md}} c {{companions}}");
  deepEqual(
    tokens.map((t) => ({ prefix: t.prefix, value: t.value })),
    [
      { prefix: "skill", value: "foo:bar" },
      { prefix: "ref", value: "./x.md" },
      { prefix: "companions", value: null },
    ],
  );
});

test("parsePlaceholders ignores non-placeholder braces", () => {
  const tokens = parsePlaceholders("nothing here {single} or {{ malformed");
  equal(tokens.length, 0);
});

test("parsePlaceholders returns positions that bracket the raw token", () => {
  const body = "x {{skill:foo:bar}} y";
  const tokens = parsePlaceholders(body);
  equal(tokens.length, 1);
  equal(body.slice(tokens[0]!.start, tokens[0]!.end), "{{skill:foo:bar}}");
});

const okRegistry: ValidatorRegistry = {
  skill: (value) => ({ ok: true, rendered: `\`${value}\`` }),
  companions: () => ({ ok: true, rendered: "## Companion files\n\n- a.md" }),
};

test("substitute replaces placeholders with validator output", () => {
  const result = substitute("see {{skill:dev-tools:ruby}}", okRegistry);
  equal(result.ok, true);
  if (result.ok) {
    equal(result.rendered, "see `dev-tools:ruby`");
  }
});

test("substitute handles bare placeholder", () => {
  const result = substitute("a\n{{companions}}\nb", okRegistry);
  equal(result.ok, true);
  if (result.ok) {
    equal(result.rendered, "a\n## Companion files\n\n- a.md\nb");
  }
});

test("substitute returns errors for unknown prefix", () => {
  const result = substitute("{{nope:foo}}", okRegistry);
  equal(result.ok, false);
  if (!result.ok) {
    equal(result.errors.length, 1);
    match(result.errors[0]!, /unknown placeholder prefix "nope"/);
    match(result.errors[0]!, /companions, skill/);
  }
});

test("substitute aggregates multiple errors", () => {
  const registry: ValidatorRegistry = {
    skill: (value) =>
      value === "good:one"
        ? { ok: true, rendered: "ok" }
        : { ok: false, error: `unknown skill "${value}"` },
  };
  const result = substitute("{{skill:bad:one}} and {{skill:bad:two}}", registry);
  equal(result.ok, false);
  if (!result.ok) {
    equal(result.errors.length, 2);
    match(result.errors[0]!, /bad:one/);
    match(result.errors[1]!, /bad:two/);
  }
});

test("substitute reports validator errors with placeholder context", () => {
  const registry: ValidatorRegistry = {
    skill: () => ({ ok: false, error: "boom" }),
  };
  const result = substitute("see {{skill:foo:bar}}", registry);
  equal(result.ok, false);
  if (!result.ok) {
    match(result.errors[0]!, /\{\{skill:foo:bar\}\}/);
    match(result.errors[0]!, /boom/);
  }
});

test("substitute leaves body unchanged when no placeholders", () => {
  const result = substitute("plain markdown with no tokens", okRegistry);
  equal(result.ok, true);
  if (result.ok) {
    equal(result.rendered, "plain markdown with no tokens");
  }
});

test("substitute calls bare-placeholder validator with null value", () => {
  let receivedValue: string | null = "untouched";
  const registry: ValidatorRegistry = {
    companions: (value) => {
      receivedValue = value;
      return { ok: true, rendered: "X" };
    },
  };
  const result = substitute("{{companions}}", registry);
  equal(result.ok, true);
  equal(receivedValue, null);
});

test("parsePlaceholders marks a `?`-suffixed prefix as a soft reference", () => {
  const [hard, soft] = parsePlaceholders("{{skill:dev:ship}} {{skill?:support:triage}}");
  equal(hard!.strength, "hard");
  equal(soft!.strength, "soft");
  equal(soft!.prefix, "skill");
  equal(soft!.value, "support:triage");
  equal(soft!.raw, "{{skill?:support:triage}}");
});

test("substitute rejects a soft placeholder whose prefix registers no soft validator", () => {
  const registry: ValidatorRegistry = { skill: (value) => ({ ok: true, rendered: value ?? "" }) };
  const result = substitute("see {{skill?:dev:ship}}", registry);
  equal(result.ok, false);
  if (!result.ok) match(result.errors.join(" | "), /unknown placeholder prefix "skill\?"/);
});

test("parsePlaceholders leaves a `?` after a non-reference prefix as literal text", () => {
  deepEqual(parsePlaceholders("{{name?}} {{ref?:a.md}} {{include?:b.md}}"), []);
});

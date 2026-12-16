import { test } from "node:test";
import { deepEqual, doesNotMatch, equal, match, ok, rejects } from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { check } from "./index.js";
import { AGENT_PLUGINS_SCHEMA } from "../plugin/index.js";
import type { PluginSource } from "../installed.js";

const NO_INSTALLED: readonly PluginSource[] = [];

interface LocalCompanionFile {
  readonly file: string;
  readonly body: string;
  readonly summary?: string;
}

interface LocalSkillFile {
  readonly plugin: string;
  readonly skill: string;
  readonly body: string;
  readonly description?: string;
  readonly whenToUse?: string;
  readonly companions?: readonly LocalCompanionFile[];
}

interface LocalDocFile {
  readonly plugin: string;
  readonly file: string;
  readonly body: string;
}

interface LocalCommandFile {
  readonly plugin: string;
  readonly command: string;
  readonly body?: string;
}

interface LocalAgentFile {
  readonly plugin: string;
  readonly agent: string;
  readonly body?: string;
}

interface LocalFixture {
  readonly skills?: readonly LocalSkillFile[];
  readonly commands?: readonly LocalCommandFile[];
  readonly agents?: readonly LocalAgentFile[];
  readonly dependencies?: Readonly<Record<string, readonly string[]>>;
  readonly docs?: readonly LocalDocFile[];
  readonly harnessDependencies?: Readonly<Record<string, readonly string[]>>;
  readonly references?: {
    readonly softRefFiles?: readonly string[];
    readonly dependencies?: "enforced" | "unchecked";
    readonly externalPlugins?: readonly string[];
  };
}

async function withLocalSrcFixture<T>(
  fixture: LocalFixture,
  fn: (repoRoot: string) => Promise<T>,
): Promise<T> {
  const repoRoot = mkdtempSync(join(tmpdir(), "harness-kit-check-local-"));
  const pluginNames = new Set<string>();
  for (const s of fixture.skills ?? []) pluginNames.add(s.plugin);
  for (const c of fixture.commands ?? []) pluginNames.add(c.plugin);
  for (const a of fixture.agents ?? []) pluginNames.add(a.plugin);
  for (const p of Object.keys(fixture.dependencies ?? {})) pluginNames.add(p);
  for (const p of Object.keys(fixture.harnessDependencies ?? {})) pluginNames.add(p);
  for (const plugin of pluginNames) {
    const pluginDir = join(repoRoot, "plugins", plugin);
    mkdirSync(pluginDir, { recursive: true });
    const manifest: Record<string, unknown> = {
      $schema: AGENT_PLUGINS_SCHEMA,
      name: plugin,
      version: "0.0.1",
      description: "fixture",
    };
    const deps = fixture.dependencies?.[plugin];
    if (deps && deps.length > 0) manifest["extensions"] = { claude: { dependencies: deps } };
    const declared = fixture.harnessDependencies?.[plugin];
    if (declared) manifest["extensions"] = { harness: { dependencies: declared } };
    writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify(manifest, null, 2) + "\n");
  }
  for (const file of fixture.skills ?? []) {
    const skillDir = join(repoRoot, "plugins", file.plugin, "skills", file.skill);
    mkdirSync(skillDir, { recursive: true });
    const companions = file.companions ?? [];
    const lines = [
      "---",
      `name: ${file.skill}`,
      `description: ${JSON.stringify(file.description ?? "x")}`,
    ];
    if (file.whenToUse !== undefined) lines.push(`when_to_use: ${JSON.stringify(file.whenToUse)}`);
    if (companions.length > 0) {
      lines.push("companions:");
      for (const c of companions) {
        lines.push(`  - file: ${c.file}`, `    summary: ${JSON.stringify(c.summary ?? c.file)}`);
      }
    }
    lines.push("---", "", "");
    writeFileSync(join(skillDir, "SKILL.md"), `${lines.join("\n")}${file.body}`);
    for (const companion of companions) {
      writeFileSync(join(skillDir, companion.file), companion.body);
    }
  }
  for (const file of fixture.commands ?? []) {
    const dir = join(repoRoot, "plugins", file.plugin, "commands");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${file.command}.md`),
      `---\nname: ${file.command}\ndescription: x\n---\n\n${file.body ?? ""}`,
    );
  }
  for (const file of fixture.agents ?? []) {
    const dir = join(repoRoot, "plugins", file.plugin, "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${file.agent}.md`),
      `---\nname: ${file.agent}\ndescription: x\n---\n\n${file.body ?? ""}`,
    );
  }
  for (const doc of fixture.docs ?? []) {
    writeFileSync(join(repoRoot, "plugins", doc.plugin, doc.file), doc.body);
  }
  const references =
    fixture.references === undefined ? "" : `references: ${JSON.stringify(fixture.references)}\n`;
  writeFileSync(
    join(repoRoot, "harness.yaml"),
    `marketplace: check-local-test\nowner:\n  name: harness-kit-tests\nvendors: { claude: { ref: harness/claude } }\n${references}`,
  );
  return fn(repoRoot).finally(() => rmSync(repoRoot, { recursive: true, force: true }));
}

interface InstalledArtifact {
  readonly plugin: string;
  readonly skill?: string;
  readonly command?: string;
  readonly agent?: string;
}

async function withInstalledFixture<T>(
  installed: readonly InstalledArtifact[],
  fn: (sources: readonly PluginSource[]) => Promise<T>,
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "harness-kit-check-installed-"));
  for (const item of installed) {
    const pluginRoot = join(root, "marketplace", item.plugin);
    mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(pluginRoot, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: item.plugin, version: "1.0.0" }),
    );
    if (item.skill) {
      const skillDir = join(pluginRoot, "skills", item.skill);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        `---\nname: ${item.skill}\ndescription: x\n---\n\nbody\n`,
      );
    }
    if (item.command) {
      const dir = join(pluginRoot, "commands");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${item.command}.md`),
        `---\nname: ${item.command}\ndescription: x\n---\n\nbody\n`,
      );
    }
    if (item.agent) {
      const dir = join(pluginRoot, "agents");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${item.agent}.md`),
        `---\nname: ${item.agent}\ndescription: x\n---\n\nbody\n`,
      );
    }
  }
  return fn([{ name: "claude", root, manifestRelativePath: ".claude-plugin/plugin.json" }]).finally(
    () => rmSync(root, { recursive: true, force: true }),
  );
}

test("check resolves a {{skill:}} ref to an installed plugin's skill", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:superpowers:tdd}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        deepEqual([...result.warnings], []);
        equal(result.checkedFiles, 1);
        equal(result.indexedSources[0]?.skillCount, 1);
      },
    );
  });
});

test("check warns, not fails, on an unresolved external skill ref", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:nope:missing}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        equal(result.warnings.length, 1);
        const warning = result.warnings[0]!;
        equal(warning.kind, "unresolved-external");
        match(warning.message, /not found among installed plugins/i);
        match(warning.token, /nope:missing/);
      },
    );
  });
});

test("check fails on an unresolved internal skill ref", async () => {
  await withInstalledFixture([], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:foo:ghost}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        equal(result.violations.length, 1);
        equal(result.violations[0]!.kind, "unresolved");
        match(result.violations[0]!.message, /not found in this marketplace/i);
        match(result.violations[0]!.token, /foo:ghost/);
        deepEqual([...result.warnings], []);
      },
    );
  });
});

test("check reports a malformed skill ref when value does not match <plugin>:<skill>", async () => {
  await withInstalledFixture([], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:lonelyid}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        equal(result.violations.length, 1);
        equal(result.violations[0]!.kind, "malformed");
      },
    );
  });
});

test("check suggests the closest match when an unresolved external skill id is a near-miss", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:supperpowers:tdd}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        equal(result.warnings.length, 1);
        match(result.warnings[0]!.message, /superpowers:tdd/);
      },
    );
  });
});

test("check reports line:col into the source file for an external warning", async () => {
  await withInstalledFixture([], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [
          {
            plugin: "foo",
            skill: "bar",
            body: "line one\nline two with {{skill:nope:miss}} ref\n",
          },
        ],
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        const warning = result.warnings[0]!;
        equal(warning.kind, "unresolved-external");
        equal(warning.line, 7);
        equal(typeof warning.column, "number");
        ok(warning.column > 1);
      },
    );
  });
});

test("check counts each scanned skill file once, regardless of how many bodies it yields", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [
          { plugin: "foo", skill: "bar", body: "{{skill:superpowers:tdd}}\n" },
          { plugin: "foo", skill: "baz", body: "no refs\n" },
        ],
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        equal(result.checkedFiles, 2);
        deepEqual([...result.violations], []);
      },
    );
  });
});

test("check returns no violations when a command ref resolves to an installed command", async () => {
  await withInstalledFixture([{ plugin: "dev-tools", command: "open-pr" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "run {{command:dev-tools:open-pr}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
      },
    );
  });
});

test("check warns on an unresolved external command ref", async () => {
  await withInstalledFixture([{ plugin: "dev-tools", command: "open-pr" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "run {{command:dev-tools:ghost}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        equal(result.warnings.length, 1);
        equal(result.warnings[0]!.kind, "unresolved-external");
        match(result.warnings[0]!.token, /command:dev-tools:ghost/);
      },
    );
  });
});

test("check suggests the closest command match when an external command id is a near-miss", async () => {
  await withInstalledFixture([{ plugin: "dev-tools", command: "open-pr" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "run {{command:dev-tools:open-prs}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        equal(result.warnings.length, 1);
        match(result.warnings[0]!.message, /dev-tools:open-pr/);
      },
    );
  });
});

test("check does not cross-suggest a skill id for an unresolved external command ref", async () => {
  await withInstalledFixture([{ plugin: "dev-tools", skill: "open-pr" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "run {{command:dev-tools:open-pr}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        equal(result.warnings.length, 1);
        equal(result.warnings[0]!.kind, "unresolved-external");
        doesNotMatch(result.warnings[0]!.message, /did you mean/);
      },
    );
  });
});

test("check returns no violations when an agent ref resolves to an installed agent", async () => {
  await withInstalledFixture([{ plugin: "dev-tools", agent: "code-reviewer" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [
          { plugin: "foo", skill: "bar", body: "dispatch {{agent:dev-tools:code-reviewer}}\n" },
        ],
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
      },
    );
  });
});

test("check warns on an unresolved external agent ref", async () => {
  await withInstalledFixture([{ plugin: "dev-tools", agent: "code-reviewer" }], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "dispatch {{agent:dev-tools:ghost}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        equal(result.warnings.length, 1);
        equal(result.warnings[0]!.kind, "unresolved-external");
        match(result.warnings[0]!.token, /agent:dev-tools:ghost/);
      },
    );
  });
});

test("check reports a malformed command ref when value does not match <plugin>:<command>", async () => {
  await withInstalledFixture([], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "{{command:lonely}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        equal(result.violations.length, 1);
        equal(result.violations[0]!.kind, "malformed");
      },
    );
  });
});

test("check reports a malformed agent ref when value does not match <plugin>:<agent>", async () => {
  await withInstalledFixture([], async (sources) => {
    await withLocalSrcFixture(
      { skills: [{ plugin: "foo", skill: "bar", body: "{{agent:lonely}}\n" }] },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        equal(result.violations.length, 1);
        equal(result.violations[0]!.kind, "malformed");
      },
    );
  });
});

test("check resolves a {{skill:}} ref to a local plugin's skill", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", body: "see {{skill:foo:bar}}\n" },
        { plugin: "foo", skill: "baz", body: "no refs\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check fails on an unresolved internal {{skill:}} when the local plugin lacks the skill", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:foo:missing}}\n" }] },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.message, /not found in this marketplace/i);
      match(result.violations[0]!.token, /skill:foo:missing/);
    },
  );
});

test("check resolves a {{command:}} ref to a local plugin's command", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "foo", skill: "bar", body: "run {{command:foo:open-pr}}\n" }],
      commands: [{ plugin: "foo", command: "open-pr" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check fails on an unresolved internal {{command:}} when the local plugin lacks the command", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "foo", skill: "bar", body: "run {{command:foo:ghost}}\n" }],
      commands: [{ plugin: "foo", command: "open-pr" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.token, /command:foo:ghost/);
    },
  );
});

test("check resolves a {{agent:}} ref to a local plugin's agent", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "foo", skill: "bar", body: "dispatch {{agent:foo:reviewer}}\n" }],
      agents: [{ plugin: "foo", agent: "reviewer" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check fails on an unresolved internal {{agent:}} when the local plugin lacks the agent", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "foo", skill: "bar", body: "dispatch {{agent:foo:ghost}}\n" }],
      agents: [{ plugin: "foo", agent: "reviewer" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.token, /agent:foo:ghost/);
    },
  );
});

test("check scans command bodies for placeholder violations", async () => {
  await withLocalSrcFixture(
    { commands: [{ plugin: "foo", command: "do-thing", body: "see {{skill:foo:ghost}}\n" }] },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.token, /skill:foo:ghost/);
    },
  );
});

test("check scans agent bodies for placeholder violations", async () => {
  await withLocalSrcFixture(
    { agents: [{ plugin: "foo", agent: "reviewer", body: "see {{skill:foo:ghost}}\n" }] },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.token, /skill:foo:ghost/);
    },
  );
});

test("check reports a malformed {{skill:}} when value does not match <plugin>:<name>", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "see {{skill:lonely}}\n" }] },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "malformed");
    },
  );
});

test("check resolves refs against the union of local and installed", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [
          {
            plugin: "foo",
            skill: "bar",
            body: "{{skill:foo:bar}} and {{skill:superpowers:tdd}}\n",
          },
        ],
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
        deepEqual([...result.warnings], []);
      },
    );
  });
});

test("check splits a mixed body: internal-missing fails, external-missing warns", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [
          { plugin: "foo", skill: "bar", body: "{{skill:nope:missing}} {{skill:foo:ghost}}\n" },
        ],
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        equal(result.violations.length, 1);
        equal(result.violations[0]!.kind, "unresolved");
        match(result.violations[0]!.token, /skill:foo:ghost/);
        const external = result.warnings.filter((w) => w.kind === "unresolved-external");
        equal(external.length, 1);
        match(external[0]!.token, /skill:nope:missing/);
      },
    );
  });
});

test("check rejects when the repo has no harness.yaml", async () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "harness-kit-check-noconfig-"));
  try {
    await withInstalledFixture([], async (sources) => {
      await rejects(check({ repoRoot, sources }), /harness\.yaml not found/);
    });
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("check warns about a slash reference to a known command written outside a placeholder", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "foo", skill: "bar", body: "run /foo:ship directly\n" }],
      commands: [{ plugin: "foo", command: "ship", body: "x\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
      const bypass = result.warnings.filter((w) => w.kind === "bypass");
      equal(bypass.length, 1);
      equal(bypass[0]!.id, "foo:ship");
      equal(bypass[0]!.prefix, "command");
    },
  );
});

test("check does not warn when a known skill is referenced through a placeholder", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", body: "see {{skill:foo:baz}}\n" },
        { plugin: "foo", skill: "baz", body: "x\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.warnings], []);
    },
  );
});

test("check validates placeholder references inside a declared companion file", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "x\n",
          companions: [{ file: "details.md", body: "see {{skill:foo:ghost}}\n" }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.file, /details\.md$/);
    },
  );
});

test("check warns about a bypass reference inside a declared companion file", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "x\n",
          companions: [{ file: "details.md", body: "ask @foo:bar directly\n" }],
        },
      ],
      agents: [{ plugin: "foo", agent: "bar", body: "y\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bypass = result.warnings.filter((w) => w.kind === "bypass");
      equal(bypass.length, 1);
      equal(bypass[0]!.id, "foo:bar");
      equal(bypass[0]!.prefix, "agent");
      match(bypass[0]!.file, /details\.md$/);
    },
  );
});

test("check warns about a bareword reference inside a companion summary", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "x\n",
          companions: [{ file: "details.md", body: "y\n", summary: "Pairs with foo:helper." }],
        },
      ],
      agents: [{ plugin: "foo", agent: "helper", body: "z\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bypass = result.warnings.filter((w) => w.kind === "bypass");
      equal(bypass.length, 1);
      equal(bypass[0]!.id, "foo:helper");
      match(bypass[0]!.file, /SKILL\.md$/);
      equal(bypass[0]!.line, 6);
    },
  );
});

test("check scans every companion summary, even when two share identical text", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "x\n",
          companions: [
            { file: "one.md", body: "a\n", summary: "Pairs with foo:helper." },
            { file: "two.md", body: "b\n", summary: "Pairs with foo:helper." },
          ],
        },
      ],
      agents: [{ plugin: "foo", agent: "helper", body: "z\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bypass = result.warnings.filter((w) => w.kind === "bypass");
      equal(bypass.length, 2);
      deepEqual(bypass.map((b) => b.line).sort(), [6, 8]);
    },
  );
});

test("check flags a backticked sibling companion .md inside a companion summary", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see {{ref:details.md}}\n",
          companions: [{ file: "details.md", body: "y\n", summary: "Deep dive in `details.md`." }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const refs = result.violations.filter((v) => v.kind === "ref-bareword");
      equal(refs.length, 1);
      equal(refs[0]!.token, "details.md");
      match(refs[0]!.file, /SKILL\.md$/);
    },
  );
});

test("check flags an unresolved reference inside the skill description", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          description: "Pairs with {{skill:foo:ghost}}.",
          body: "x\n",
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const unresolved = result.violations.filter((v) => v.kind === "unresolved");
      equal(unresolved.length, 1);
      equal(unresolved[0]!.token, "{{skill:foo:ghost}}");
      match(unresolved[0]!.file, /SKILL\.md$/);
      equal(unresolved[0]!.line, 3);
    },
  );
});

test("check warns about a bareword reference inside the skill description", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          description: "Pairs with foo:helper.",
          body: "x\n",
        },
      ],
      agents: [{ plugin: "foo", agent: "helper", body: "z\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bypass = result.warnings.filter((w) => w.kind === "bypass");
      equal(bypass.length, 1);
      equal(bypass[0]!.id, "foo:helper");
      match(bypass[0]!.file, /SKILL\.md$/);
      equal(bypass[0]!.line, 3);
    },
  );
});

test("check fails on a hyphenated sibling skill named as a plain word in a description", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", description: "Not a diff review (baz-qux).", body: "x\n" },
        { plugin: "foo", skill: "baz-qux", body: "y\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const names = result.violations.filter((v) => v.kind === "plain-name");
      equal(names.length, 1);
      equal(names[0]!.token, "baz-qux");
      match(names[0]!.message, /\{\{skill:foo:baz-qux\}\}/);
      equal(names[0]!.line, 3);
    },
  );
});

test("check warns, without failing, on a single-word sibling skill named in a description", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", description: "A person goes to baz first.", body: "x\n" },
        { plugin: "foo", skill: "baz", body: "y\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const ambiguous = result.warnings.filter((w) => w.kind === "ambiguous-name");
      equal(ambiguous.length, 1);
      equal(ambiguous[0]!.token, "baz");
      deepEqual(
        result.violations.filter((v) => v.kind === "plain-name"),
        [],
      );
    },
  );
});

test("check leaves a sibling skill named as a plain word in the skill body alone", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", body: "Not a diff review (baz-qux), ask baz.\n" },
        { plugin: "foo", skill: "baz-qux", body: "y\n" },
        { plugin: "foo", skill: "baz", body: "z\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "plain-name"),
        [],
      );
      deepEqual(
        result.warnings.filter((w) => w.kind === "ambiguous-name"),
        [],
      );
    },
  );
});

test("check flags a bare companion .md path referenced in prose", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see details.md for more\n",
          companions: [{ file: "details.md", body: "y\n", summary: "Deep dive." }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const refs = result.violations.filter((v) => v.kind === "ref-bareword");
      equal(refs.length, 1);
      equal(refs[0]!.token, "details.md");
      match(refs[0]!.file, /SKILL\.md$/);
    },
  );
});

test("check does not flag a prose filename that only resolves outside the plugin", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "read the project's AGENTS.md first\n" }] },
    async (repoRoot) => {
      writeFileSync(join(repoRoot, "AGENTS.md"), "harness repo instructions\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "ref-bareword"),
        [],
      );
    },
  );
});

test("check does not flag a companion .md path used as a markdown link target", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see [the details](details.md) for more\n",
          companions: [{ file: "details.md", body: "y\n", summary: "Deep dive." }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "ref-bareword"),
        [],
      );
    },
  );
});

test("check does not flag a companion .md path in a reference-style link definition", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see [the details][d] for more\n\n[d]: details.md\n",
          companions: [{ file: "details.md", body: "y\n", summary: "Deep dive." }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "ref-bareword"),
        [],
      );
    },
  );
});

test("check does not flag a companion .md path in an angle-bracket link target", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see [the details](<details.md>) for more\n",
          companions: [{ file: "details.md", body: "y\n", summary: "Deep dive." }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "ref-bareword"),
        [],
      );
    },
  );
});

test("check fails with a clear error when a declared companion file is missing on disk", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "body\n" }] },
    async (repoRoot) => {
      writeFileSync(
        join(repoRoot, "plugins/foo/skills/bar/SKILL.md"),
        "---\nname: bar\ndescription: x\ncompanions:\n  - file: gone.md\n    summary: gone\n---\n\nbody\n",
      );
      await rejects(
        check({ repoRoot, sources: NO_INSTALLED }),
        /companion "gone\.md" declared but not present/,
      );
    },
  );
});

test("check flags a backticked bareword that names a known local skill", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "caller", body: "delegate to `worker` now\n" },
        { plugin: "foo", skill: "worker", body: "does work\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bareword = result.violations.filter((v) => v.kind === "bareword");
      equal(bareword.length, 1);
      equal(bareword[0]!.token, "worker");
      match(bareword[0]!.message, /\{\{skill:foo:worker\}\}/);
    },
  );
});

test("check does not flag a skill backticking its own leaf name", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "verify", body: "`verify` runs the suite\n" }] },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "bareword"),
        [],
      );
    },
  );
});

test("check flags a backticked leaf inside a command invoke body", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "foo", skill: "ship", body: "ships it\n" }],
      commands: [{ plugin: "foo", command: "go", body: "Invoke `ship` skill on `$1`.\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bareword = result.violations.filter((v) => v.kind === "bareword");
      equal(bareword.length, 1);
      equal(bareword[0]!.token, "ship");
      match(bareword[0]!.file, /go\.md$/);
    },
  );
});

test("check flags a backticked bareword in a plugin-root doc file (README, auto-invoke)", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "worker", body: "does work\n" }] },
    async (repoRoot) => {
      writeFileSync(
        join(repoRoot, "plugins", "foo", "README.md"),
        "the `worker` skill does the work\n",
      );
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const bareword = result.violations.filter((v) => v.kind === "bareword");
      equal(bareword.length, 1);
      equal(bareword[0]!.token, "worker");
      match(bareword[0]!.file, /README\.md$/);
    },
  );
});

test("check does not scan markdown under a plugin's evals dir", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "worker", body: "does work\n" }] },
    async (repoRoot) => {
      const caseDir = join(repoRoot, "plugins", "foo", "claude", "evals", "case");
      mkdirSync(caseDir, { recursive: true });
      writeFileSync(join(caseDir, "prompt.md"), "use the `worker` skill on foo:worker\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(result.violations, []);
    },
  );
});

test("check does not flag a backticked lang-skill leaf", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "rspec", body: "test guidance\n" },
        { plugin: "foo", skill: "caller", body: "run `rspec` to test\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "bareword"),
        [],
      );
    },
  );
});

test("check flags a backticked sibling companion .md as a ref bypass", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "full detail in `procedure.md`\n",
          companions: [{ file: "procedure.md", body: "steps\n" }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      const refs = result.violations.filter((v) => v.kind === "ref-bareword");
      equal(refs.length, 1);
      equal(refs[0]!.token, "procedure.md");
      match(refs[0]!.message, /\{\{ref:procedure\.md\}\}/);
    },
  );
});

test("check does not flag an already-templated companion ref or a generic .md mention", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see {{ref:procedure.md}} and each skill's own `rationalizations.md`\n",
          companions: [{ file: "procedure.md", body: "steps\n" }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.filter((v) => v.kind === "ref-bareword"),
        [],
      );
    },
  );
});

test("check resolves a {{ref:}} to a companion file that exists", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        {
          plugin: "foo",
          skill: "bar",
          body: "see {{ref:procedure.md}}\n",
          companions: [{ file: "procedure.md", body: "steps\n" }],
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check allows a {{ref:}} up to a shared file inside its own plugin", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "see {{ref:../../shared/thing.md}}\n" }] },
    async (repoRoot) => {
      mkdirSync(join(repoRoot, "plugins/foo/shared"), { recursive: true });
      writeFileSync(join(repoRoot, "plugins/foo/shared/thing.md"), "shared\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check does not treat a sibling plugin sharing a name prefix as inside", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", body: "see {{ref:../../../foo-extra/shared/thing.md}}\n" },
        { plugin: "foo-extra", skill: "qux", body: "body\n" },
      ],
    },
    async (repoRoot) => {
      mkdirSync(join(repoRoot, "plugins/foo-extra/shared"), { recursive: true });
      writeFileSync(join(repoRoot, "plugins/foo-extra/shared/thing.md"), "shared\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      match(result.violations[0]!.message, /outside its plugin/i);
    },
  );
});

test("check fails on a {{ref:}} that escapes its own plugin", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        { plugin: "foo", skill: "bar", body: "see {{ref:../../../baz/shared/thing.md}}\n" },
        { plugin: "baz", skill: "qux", body: "body\n" },
      ],
    },
    async (repoRoot) => {
      mkdirSync(join(repoRoot, "plugins/baz/shared"), { recursive: true });
      writeFileSync(join(repoRoot, "plugins/baz/shared/thing.md"), "shared\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
      match(result.violations[0]!.message, /outside its plugin/i);
    },
  );
});

test("check ignores docs outside the plugins dir when no doc roots are given", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "body\n" }] },
    async (repoRoot) => {
      const docsDir = join(repoRoot, "docs");
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(join(docsDir, "reference.md"), "invoke `bar` to do the thing\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 0);
    },
  );
});

test("check flags a bareword skill name in a doc root outside the plugins dir", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "body\n" }] },
    async (repoRoot) => {
      const docsDir = join(repoRoot, "docs");
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(join(docsDir, "reference.md"), "invoke `bar` to do the thing\n");
      const result = await check({ repoRoot, docRoots: [docsDir], sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "bareword");
      equal(result.violations[0]!.token, "bar");
    },
  );
});

test("check flags an unresolved reference in a config with no doc roots given", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "body\n" }] },
    async (repoRoot) => {
      const configsDir = join(repoRoot, "configs");
      mkdirSync(configsDir, { recursive: true });
      writeFileSync(join(configsDir, "AGENTS.md"), "see {{skill:foo:ghost}}\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
    },
  );
});

test("check flags an unresolved reference in a single-file doc root", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "body\n" }] },
    async (repoRoot) => {
      const readme = join(repoRoot, "README.md");
      writeFileSync(readme, "see {{skill:foo:ghost}}\n");
      const result = await check({ repoRoot, docRoots: [readme], sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "unresolved");
    },
  );
});

test("check does not double-report a doc root that overlaps a plugin dir", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "bar", body: "invoke `bar-baz` here\n" }] },
    async (repoRoot) => {
      const result = await check({
        repoRoot,
        docRoots: [join(repoRoot, "plugins")],
        sources: NO_INSTALLED,
      });
      equal(result.violations.length, 0);
    },
  );
});

const BOTH_VENDORS =
  "marketplace: check-local-test\nowner:\n  name: harness-kit-tests\nvendors: { claude: { ref: harness/claude }, codex: { ref: harness/codex } }\n";

function writeOverlaySkill(repoRoot: string, overlayRel: string): void {
  const skillDir = join(repoRoot, "plugins/foo", overlayRel);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: bar\ndescription: x\n---\n\nbody\n");
}

test("check resolves a reference to a skill defined only in the vendor's overlay", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "a", body: "use {{skill:foo:bar}}\n" }] },
    async (repoRoot) => {
      writeOverlaySkill(repoRoot, "claude/skills/bar");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(result.violations, []);
    },
  );
});

test("check reports a neutral reference once when only another vendor's overlay defines it", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "a", body: "use {{skill:foo:bar}}\n" }] },
    async (repoRoot) => {
      writeFileSync(join(repoRoot, "harness.yaml"), BOTH_VENDORS);
      writeOverlaySkill(repoRoot, "codex/skills/bar");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((v) => v.token),
        ["{{skill:foo:bar}}"],
      );
    },
  );
});

test("check reports a violation in an overlay file at its physical path", async () => {
  await withLocalSrcFixture(
    { skills: [{ plugin: "foo", skill: "a", body: "fine\n" }] },
    async (repoRoot) => {
      const overlaySkill = join(repoRoot, "plugins/foo/claude/skills/a/SKILL.md");
      mkdirSync(dirname(overlaySkill), { recursive: true });
      writeFileSync(overlaySkill, "---\nname: a\ndescription: x\n---\n\nuse {{skill:foo:nope}}\n");
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((v) => v.file),
        [overlaySkill],
      );
    },
  );
});

const SOFT_TARGET: LocalSkillFile = { plugin: "support", skill: "triage", body: "body\n" };

test("check accepts a soft skill ref inside when_to_use", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        SOFT_TARGET,
        {
          plugin: "dev",
          skill: "classify",
          body: "body\n",
          whenToUse: "Not for tickets: that is {{skill?:support:triage}}.",
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check rejects a soft skill ref in a skill body", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        SOFT_TARGET,
        { plugin: "dev", skill: "classify", body: "hand off to {{skill?:support:triage}}\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      equal(result.violations.length, 1);
      equal(result.violations[0]!.kind, "soft-misplaced");
      match(result.violations[0]!.token, /skill\?:support:triage/);
    },
  );
});

test("check rejects a soft skill ref in the description", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        SOFT_TARGET,
        {
          plugin: "dev",
          skill: "classify",
          body: "body\n",
          description: "Not {{skill?:support:triage}}.",
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((violation) => violation.kind),
        ["soft-misplaced"],
      );
    },
  );
});

test("check accepts a soft skill ref in a file listed under references.softRefFiles", async () => {
  await withLocalSrcFixture(
    {
      skills: [SOFT_TARGET, { plugin: "dev", skill: "classify", body: "body\n" }],
      docs: [
        { plugin: "dev", file: "auto-invoke.md", body: "tickets: {{skill?:support:triage}}\n" },
      ],
      references: { softRefFiles: ["auto-invoke.md"] },
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check rejects a soft skill ref in a plugin doc that is not a listed router", async () => {
  await withLocalSrcFixture(
    {
      skills: [SOFT_TARGET, { plugin: "dev", skill: "classify", body: "body\n" }],
      docs: [
        { plugin: "dev", file: "auto-invoke.md", body: "tickets: {{skill?:support:triage}}\n" },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((violation) => violation.kind),
        ["soft-misplaced"],
      );
    },
  );
});

test("check fails a soft skill ref that only an installed plugin could satisfy", async () => {
  await withInstalledFixture([{ plugin: "superpowers", skill: "tdd" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [
          {
            plugin: "dev",
            skill: "classify",
            body: "body\n",
            whenToUse: "Not {{skill?:superpowers:tdd}}.",
          },
        ],
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual(
          result.violations.map((violation) => violation.kind),
          ["unresolved"],
        );
        match(result.violations[0]!.message, /must name a local skill/);
      },
    );
  });
});

const BASE_SKILL: LocalSkillFile = { plugin: "base", skill: "scope", body: "body\n" };
const CALLING_BASE: LocalSkillFile = {
  plugin: "dev",
  skill: "ship",
  body: "run {{skill:base:scope}}\n",
};

test("check ignores undeclared cross-plugin calls while dependencies are unchecked", async () => {
  await withLocalSrcFixture({ skills: [BASE_SKILL, CALLING_BASE] }, async (repoRoot) => {
    const result = await check({ repoRoot, sources: NO_INSTALLED });
    deepEqual([...result.violations], []);
  });
});

test("check fails a call into a plugin the caller does not depend on once dependencies are enforced", async () => {
  await withLocalSrcFixture(
    { skills: [BASE_SKILL, CALLING_BASE], references: { dependencies: "enforced" } },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((violation) => violation.kind),
        ["undeclared-dependency"],
      );
      match(result.violations[0]!.message, /`dev` calls `base:scope`/);
    },
  );
});

test("check accepts a call into a declared dependency when dependencies are enforced", async () => {
  await withLocalSrcFixture(
    {
      skills: [BASE_SKILL, CALLING_BASE],
      harnessDependencies: { dev: ["base"] },
      references: { dependencies: "enforced" },
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check fails a call that reaches a plugin only through another dependency", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        BASE_SKILL,
        { plugin: "dev", skill: "ship", body: "body\n" },
        { plugin: "red-team", skill: "advance", body: "run {{skill:base:scope}}\n" },
      ],
      harnessDependencies: { dev: ["base"], "red-team": ["dev"] },
      references: { dependencies: "enforced" },
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((violation) => violation.kind),
        ["undeclared-dependency"],
      );
    },
  );
});

test("check accepts a call into a declared external plugin when dependencies are enforced", async () => {
  await withInstalledFixture([{ plugin: "slack", skill: "post" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [{ plugin: "dev", skill: "ship", body: "run {{skill:slack:post}}\n" }],
        references: { dependencies: "enforced", externalPlugins: ["slack"] },
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual([...result.violations], []);
      },
    );
  });
});

test("check fails a call into an undeclared external plugin when dependencies are enforced", async () => {
  await withInstalledFixture([{ plugin: "slack", skill: "post" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [{ plugin: "dev", skill: "ship", body: "run {{skill:slack:post}}\n" }],
        references: { dependencies: "enforced" },
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        deepEqual(
          result.violations.map((violation) => violation.kind),
          ["undeclared-dependency"],
        );
      },
    );
  });
});

test("check lets a soft ref cross plugins without a declared dependency", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        SOFT_TARGET,
        {
          plugin: "dev",
          skill: "classify",
          body: "body\n",
          whenToUse: "Not for tickets: {{skill?:support:triage}}.",
        },
      ],
      references: { dependencies: "enforced" },
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual([...result.violations], []);
    },
  );
});

test("check rejects a soft skill ref in a description whose YAML form differs from its value", async () => {
  await withLocalSrcFixture(
    {
      skills: [
        SOFT_TARGET,
        {
          plugin: "dev",
          skill: "classify",
          body: "body\n",
          description: 'Say "no"; that is {{skill?:support:triage}}.',
        },
      ],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((violation) => violation.kind),
        ["soft-misplaced"],
      );
    },
  );
});

test("check validates markdown beside a skill that the skill does not declare as a companion", async () => {
  await withLocalSrcFixture(
    {
      skills: [{ plugin: "dev", skill: "classify", body: "body\n" }],
      docs: [{ plugin: "dev", file: "skills/classify/notes.md", body: "see {{skill:dev:gone}}\n" }],
    },
    async (repoRoot) => {
      const result = await check({ repoRoot, sources: NO_INSTALLED });
      deepEqual(
        result.violations.map((violation) => violation.kind),
        ["unresolved"],
      );
      match(result.violations[0]!.file, /notes\.md$/);
    },
  );
});

test("check points an undeclared external call at references.externalPlugins only", async () => {
  await withInstalledFixture([{ plugin: "slack", skill: "post" }], async (sources) => {
    await withLocalSrcFixture(
      {
        skills: [{ plugin: "dev", skill: "ship", body: "run {{skill:slack:post}}\n" }],
        references: { dependencies: "enforced" },
      },
      async (repoRoot) => {
        const result = await check({ repoRoot, sources });
        match(result.violations[0]!.message, /references\.externalPlugins/);
        doesNotMatch(result.violations[0]!.message, /plugin\.json/);
      },
    );
  });
});

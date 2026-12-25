import { test } from "node:test";
import { deepEqual, equal, match, ok, rejects, throws } from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  vendor as claudeVendor,
  makeVendor,
  readDisabledPluginKeys,
  stageIntoPlace,
} from "./index.js";
import { discoverInstalled } from "../../installed.js";
import type { CommandRunner } from "../../install/runner.js";
import type { Catalog, ResolvedPlugin } from "../../layout/index.js";
import { AGENT_PLUGINS_SCHEMA } from "../../plugin/index.js";
import type { VendorInstallContext } from "../../vendor/schema.js";

async function withSettings<T>(
  enabledPlugins: unknown,
  fn: (dist: string, home: string) => T | Promise<T>,
): Promise<T> {
  const sandbox = mkdtempSync(join(tmpdir(), "harness-kit-claude-settings-"));
  const dist = join(sandbox, "dist");
  const configsDir = join(dist, "claude/configs");
  mkdirSync(configsDir, { recursive: true });
  const body = enabledPlugins === undefined ? {} : { enabledPlugins };
  writeFileSync(join(configsDir, "settings.json"), JSON.stringify(body));
  try {
    return await fn(dist, join(sandbox, "home"));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

interface Call {
  readonly cmd: string;
  readonly args: readonly string[];
}

function recordingRunner(home?: string): { run: CommandRunner; calls: Call[] } {
  const calls: Call[] = [];
  const run: CommandRunner = async (cmd, args) => {
    calls.push({ cmd, args });
    if (home !== undefined && args[0] === "plugin" && args[1] === "install") {
      registerPlugin(home, args[2]!);
    }
  };
  return { run, calls };
}

function registerPlugin(home: string, key: string): void {
  const registryFile = join(home, "plugins/installed_plugins.json");
  const registry: { version: number; plugins: Record<string, unknown> } = existsSync(registryFile)
    ? (JSON.parse(readFileSync(registryFile, "utf8")) as {
        version: number;
        plugins: Record<string, unknown>;
      })
    : { version: 2, plugins: {} };
  const [name, marketplace] = key.split("@");
  registry.plugins[key] = [
    {
      scope: "user",
      installPath: join(home, "plugins/cache", marketplace!, name!, "0.0.0"),
      version: "0.0.0",
    },
  ];
  mkdirSync(dirname(registryFile), { recursive: true });
  writeFileSync(registryFile, JSON.stringify(registry));
}

function ctx(over: Partial<VendorInstallContext> = {}): VendorInstallContext {
  const { run } = recordingRunner();
  return {
    distRoot: "/tmp/dist",
    marketplace: "test-market",
    plugins: [],
    source: { kind: "local" },
    run,
    log: () => undefined,
    ...over,
  };
}

test("claudeVendor default home is ~/.claude", () => {
  equal(claudeVendor.name, "claude");
  match(claudeVendor.home, /\.claude$/);
  equal(claudeVendor.pluginManifestPath, ".claude-plugin/plugin.json");
});

test("claudeVendor.catalogPath is .claude-plugin/marketplace.json", () => {
  equal(claudeVendor.catalogPath, ".claude-plugin/marketplace.json");
});

test("claudeVendor.emitCatalog lists discovered plugins with relative sources and descriptions", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "harness-kit-claude-emit-"));
  try {
    const plugin = (name: string): ResolvedPlugin => ({
      name,
      pluginDir: `/repo/plugins/${name}`,
      manifestPath: `/repo/plugins/${name}/plugin.json`,
      manifest: {
        $schema: AGENT_PLUGINS_SCHEMA,
        name,
        version: "1.0.0",
        description: `${name} plugin`,
      },
      hookRequires: [],
      dependencies: [],
      hooksDir: `/repo/plugins/${name}/hooks`,
    });
    const catalog: Catalog = {
      name: "shop",
      owner: { name: "Acme" },
      extensions: { claude: { metadata: { version: "2" } } },
      plugins: [plugin("alpha"), plugin("beta")],
    };
    await claudeVendor.emitCatalog({ vendorDir: sandbox, catalog });
    const parsed: unknown = JSON.parse(
      readFileSync(join(sandbox, ".claude-plugin/marketplace.json"), "utf8"),
    );
    deepEqual(parsed, {
      name: "shop",
      owner: { name: "Acme" },
      metadata: { version: "2" },
      plugins: [
        { name: "alpha", source: "./plugins/alpha", description: "alpha plugin" },
        { name: "beta", source: "./plugins/beta", description: "beta plugin" },
      ],
    });
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("claudeVendor.install in remote mode installs each unregistered plugin without uninstalling", async () => {
  await withHome(async (home, dist) => {
    const alpha = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const beta = writeDistPlugin(dist, "beta", "0.2.0", "beta-v0");
    const { run, calls } = recordingRunner(home);
    await makeVendor(home).install(
      ctx({
        run,
        source: {
          kind: "remote",
          repository: { owner: "foo", name: "bar", slug: "foo/bar" },
          ref: "harness/claude",
        },
        distRoot: dist,
        plugins: [
          { name: "alpha", path: alpha, version: "1.0.0" },
          { name: "beta", path: beta, version: "0.2.0" },
        ],
      }),
    );
    const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
    deepEqual(cmds, [
      "claude plugin marketplace remove test-market --scope local",
      "claude plugin marketplace add foo/bar#harness/claude",
      "claude plugin marketplace update test-market",
      "claude plugin install alpha@test-market",
      "claude plugin install beta@test-market",
    ]);
  });
});

test("claudeVendor.install in remote mode repoints the marketplace at the repository claude ref", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "harness-kit-claude-remote-"));
  try {
    const dist = join(sandbox, "dist");
    const home = join(sandbox, "home");
    const path = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const { run, calls } = recordingRunner(home);
    await makeVendor(home).install(
      ctx({
        run,
        source: {
          kind: "remote",
          repository: { owner: "foo", name: "bar", slug: "foo/bar" },
          ref: "harness/claude",
        },
        distRoot: dist,
        plugins: [{ name: "alpha", path, version: "1.0.0" }],
      }),
    );
    const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
    deepEqual(cmds.slice(0, 3), [
      "claude plugin marketplace remove test-market --scope local",
      "claude plugin marketplace add foo/bar#harness/claude",
      "claude plugin marketplace update test-market",
    ]);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("claudeVendor.install in remote mode fails when the marketplace cannot be added", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const run: CommandRunner = async (_cmd, args) => {
      if (args[1] === "marketplace" && args[2] === "add") throw new Error("repository not found");
    };
    await rejects(
      makeVendor(home).install(
        ctx({
          run,
          source: {
            kind: "remote",
            repository: { owner: "foo", name: "bar", slug: "foo/bar" },
            ref: "harness/claude",
          },
          distRoot: dist,
          plugins: [{ name: "alpha", path, version: "1.0.0" }],
        }),
      ),
      /repository not found/,
    );
  });
});

test("claudeVendor.install in local mode adds the dist marketplace instead of updating", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const { run, calls } = recordingRunner(home);
    await makeVendor(home).install(
      ctx({
        run,
        source: { kind: "local" },
        distRoot: dist,
        plugins: [{ name: "alpha", path, version: "1.0.0" }],
      }),
    );
    const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
    deepEqual(cmds, [
      `claude plugin marketplace add ${join(dist, "claude")} --scope local`,
      "claude plugin install alpha@test-market",
    ]);
  });
});

test("claudeVendor.install never uninstalls an already-registered plugin", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    const existing = join(home, "plugins/cache/test-market/alpha/1.0.0");
    mkdirSync(existing, { recursive: true });
    writeFileSync(join(existing, "marker.txt"), "alpha-v1");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [{ scope: "user", installPath: existing, version: "1.0.0" }],
      },
    });
    const { run, calls } = recordingRunner();
    await makeVendor(home).install(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
    ok(
      !cmds.some((c) => c.startsWith("claude plugin uninstall")),
      "an installed plugin is refreshed in place, never uninstalled",
    );
    ok(
      !cmds.includes("claude plugin install alpha@test-market"),
      "no reinstall needed for an already-registered plugin",
    );
    const entry = readRegistry(home).plugins["alpha@test-market"]![0]!;
    equal(entry["version"], "2.0.0");
    equal(entry["installPath"], join(home, "plugins/cache/test-market/alpha/2.0.0"));
    equal(
      readFileSync(join(home, "plugins/cache/test-market/alpha/2.0.0/marker.txt"), "utf8"),
      "alpha-v2",
    );
  });
});

test("claudeVendor.install fails loudly when the CLI install does not register the plugin", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, { version: 2, plugins: {} });
    const run: CommandRunner = async () => undefined;
    await rejects(
      makeVendor(home).install(
        ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
      ),
      /did not register the plugin/,
    );
  });
});

test("claudeVendor.install populates the cache for a newly registered plugin", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, { version: 2, plugins: {} });
    const dest = join(home, "plugins/cache/test-market/alpha/2.0.0");
    const run: CommandRunner = async (_cmd, args) => {
      if (args[1] !== "install") return;
      writeInstalledRegistry(home, {
        version: 2,
        plugins: {
          "alpha@test-market": [{ scope: "user", installPath: dest, version: "2.0.0" }],
        },
      });
    };
    await makeVendor(home).install(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    equal(
      readFileSync(join(dest, "marker.txt"), "utf8"),
      "alpha-v2",
      "registry entry resolves to a populated cache dir, never a dangling path",
    );
  });
});

test("claudeVendor.install keeps the live plugin cache when staging the new copy fails", async () => {
  await withHome(async (home, dist) => {
    const live = join(home, "plugins/cache/test-market/alpha/1.0.0");
    mkdirSync(live, { recursive: true });
    writeFileSync(join(live, "marker.txt"), "alpha-v1");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [{ scope: "user", installPath: live, version: "1.0.0" }],
      },
    });
    const { run } = recordingRunner();
    await rejects(
      makeVendor(home).install(
        ctx({
          run,
          distRoot: dist,
          plugins: [
            { name: "alpha", path: join(dist, "claude/plugins/missing"), version: "2.0.0" },
          ],
        }),
      ),
    );
    equal(
      readFileSync(join(live, "marker.txt"), "utf8"),
      "alpha-v1",
      "the working install survives a failed refresh",
    );
  });
});

test("claudeVendor.install keeps the live plugin intact when the copy fails partway through", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1-rebuilt");
    const unreadable = join(path, "unreadable");
    mkdirSync(unreadable, { recursive: true });
    writeFileSync(join(unreadable, "payload.txt"), "secret");
    chmodSync(unreadable, 0o000);
    const live = join(home, "plugins/cache/test-market/alpha/1.0.0");
    mkdirSync(live, { recursive: true });
    writeFileSync(join(live, "marker.txt"), "alpha-v1");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [{ scope: "user", installPath: live, version: "1.0.0" }],
      },
    });
    try {
      const { run } = recordingRunner(home);
      await rejects(
        makeVendor(home).install(
          ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "1.0.0" }] }),
        ),
        /cannot copy plugin from/,
      );
    } finally {
      chmodSync(unreadable, 0o755);
    }
    equal(
      readFileSync(join(live, "marker.txt"), "utf8"),
      "alpha-v1",
      "a copy that dies mid-flight never touches the live plugin",
    );
    deepEqual(
      readdirSync(join(home, "plugins/.staging")),
      [],
      "the half-copied payload is cleaned up",
    );
  });
});

test("stageIntoPlace leaves the live plugin untouched when it cannot be displaced", async () => {
  await withHome(async (home, dist) => {
    const source = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1-rebuilt");
    const parent = join(home, "plugins/cache/test-market/alpha");
    const live = join(parent, "1.0.0");
    mkdirSync(live, { recursive: true });
    writeFileSync(join(live, "marker.txt"), "alpha-v1");
    chmodSync(parent, 0o500);
    try {
      await rejects(stageIntoPlace(home, source, live), /EACCES/);
    } finally {
      chmodSync(parent, 0o755);
    }
    equal(
      readFileSync(join(live, "marker.txt"), "utf8"),
      "alpha-v1",
      "a plugin that cannot be displaced is never removed",
    );
    deepEqual(
      readdirSync(join(home, "plugins/.staging")),
      [],
      "a failure that displaces nothing leaves no staging debris to accumulate",
    );
  });
});

test("claudeVendor.install keeps the live plugin when the incoming copy cannot be staged", async () => {
  await withHome(async (home, dist) => {
    const live = join(home, "plugins/cache/test-market/alpha/1.0.0");
    mkdirSync(live, { recursive: true });
    writeFileSync(join(live, "marker.txt"), "alpha-v1");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [{ scope: "user", installPath: live, version: "1.0.0" }],
      },
    });
    const { run } = recordingRunner(home);
    await rejects(
      makeVendor(home).install(
        ctx({
          run,
          distRoot: dist,
          plugins: [{ name: "alpha", path: join(dist, "claude/plugins/absent"), version: "1.0.0" }],
        }),
      ),
    );
    equal(
      readFileSync(join(live, "marker.txt"), "utf8"),
      "alpha-v1",
      "a failed copy never displaces the working install",
    );
    deepEqual(
      readdirSync(join(home, "plugins/.staging")),
      [],
      "failed staging leaves no debris behind",
    );
  });
});

test("claudeVendor.install spares a version dir another registry entry still points at", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    const shared = join(home, "plugins/cache/test-market/alpha/1.0.0");
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, "marker.txt"), "alpha-v1");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [{ scope: "user", installPath: shared, version: "1.0.0" }],
        "alpha-legacy@test-market": [{ scope: "user", installPath: shared, version: "1.0.0" }],
      },
    });
    const { run } = recordingRunner(home);
    await makeVendor(home).install(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    equal(
      readFileSync(join(shared, "marker.txt"), "utf8"),
      "alpha-v1",
      "pruning never deletes a dir another plugin key still depends on",
    );
    equal(existsSync(join(shared, ".orphaned_at")), false, "nor retires it");
    equal(
      readRegistry(home).plugins["alpha-legacy@test-market"]![0]!["installPath"],
      shared,
      "the untouched key keeps pointing at a dir that still exists",
    );
  });
});

test("claudeVendor.install leaves no staging dirs inside the scanned cache tree", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [
          {
            scope: "user",
            installPath: join(home, "plugins/cache/test-market/alpha/1.0.0"),
            version: "1.0.0",
          },
        ],
      },
    });
    const { run } = recordingRunner();
    const vendor = makeVendor(home);
    await vendor.install(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    const staged = await mkdtemp(join(home, "plugins/.staging/incoming-"));
    cpSync(path, join(staged, "payload"), { recursive: true });
    const found = await discoverInstalled([
      {
        name: "claude",
        root: join(home, "plugins/cache"),
        manifestRelativePath: vendor.pluginManifestPath,
      },
    ]);
    deepEqual(
      found.skills.map((s) => s.plugin),
      ["alpha"],
      "a staging copy in flight is invisible to the scanner — no duplicate plugin",
    );
    deepEqual(
      readdirSync(join(home, "plugins/cache/test-market/alpha")),
      ["2.0.0"],
      "only the real version dir remains — no staging sibling for the scanner to find",
    );
    deepEqual(
      await vendor.installedVersions(ctx({ run, distRoot: dist })),
      new Map([["alpha", "2.0.0"]]),
      "installedVersions never reports a staging dir as a version",
    );
  });
});

test("claudeVendor.install prunes leaked temp_* staging dirs but spares real marketplaces", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-prune-"));
  try {
    const marketplaces = join(home, "plugins/marketplaces");
    for (const name of ["temp_111", "temp_222", "acme-marketplace", "claude-plugins-official"]) {
      mkdirSync(join(marketplaces, name), { recursive: true });
    }
    const dist = join(home, "dist");
    const path = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const { run } = recordingRunner(home);
    const v = makeVendor(home);
    await v.install(
      ctx({
        run,
        source: { kind: "local" },
        distRoot: dist,
        plugins: [{ name: "alpha", path, version: "1.0.0" }],
      }),
    );
    deepEqual(readdirSync(marketplaces).sort(), ["acme-marketplace", "claude-plugins-official"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.install is a no-op when no plugins", async () => {
  const { run, calls } = recordingRunner();
  await claudeVendor.install(ctx({ run, plugins: [] }));
  equal(calls.length, 0);
});

test("claudeVendor.uninstall uninstalls each plugin + removes marketplace", async () => {
  const { run, calls } = recordingRunner();
  await claudeVendor.uninstall(
    ctx({
      run,
      plugins: [{ name: "alpha", path: "/x", version: "1.0.0" }],
    }),
  );
  const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
  deepEqual(cmds, [
    "claude plugin uninstall alpha@test-market",
    "claude plugin marketplace remove test-market",
  ]);
});

test("readDisabledPluginKeys returns empty set when settings.json is missing", () => {
  const keys = readDisabledPluginKeys(join(tmpdir(), "harness-kit-no-such-dir"));
  equal(keys.size, 0);
});

test("claudeVendor.isInstalled is true when a plugin version is cached for the marketplace", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-home-"));
  try {
    const cached = join(home, "plugins/cache/shop/alpha/1.0.0/.claude-plugin");
    mkdirSync(cached, { recursive: true });
    writeFileSync(join(cached, "plugin.json"), JSON.stringify({ name: "alpha", version: "1.0.0" }));
    const v = makeVendor(home);
    equal(await v.isInstalled(ctx({ marketplace: "shop" })), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.isInstalled is false when the plugin cache is empty", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-home-"));
  try {
    const v = makeVendor(home);
    equal(await v.isInstalled(ctx({ marketplace: "shop", distRoot: home })), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.isInstalled is false when only config links exist but no plugin is cached", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-home-"));
  try {
    writeFileSync(join(home, "settings.json"), "{}");
    const v = makeVendor(home);
    equal(await v.isInstalled(ctx({ marketplace: "shop", distRoot: home })), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.installedVersions reads each cached plugin's manifest version", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-home-"));
  try {
    const manifestDir = join(home, "plugins/cache/shop/alpha/1.2.3/.claude-plugin");
    mkdirSync(manifestDir, { recursive: true });
    writeFileSync(
      join(manifestDir, "plugin.json"),
      JSON.stringify({ name: "alpha", version: "1.2.3" }),
    );
    const v = makeVendor(home);
    const versions = await v.installedVersions(ctx({ marketplace: "shop" }));
    equal(versions.get("alpha"), "1.2.3");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.installedVersions omits a plugin whose manifest is unreadable", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-home-"));
  try {
    mkdirSync(join(home, "plugins/cache/shop/broken"), { recursive: true });
    const v = makeVendor(home);
    const versions = await v.installedVersions(ctx({ marketplace: "shop" }));
    equal(versions.has("broken"), false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.installedVersions deterministically picks the latest when several version dirs coexist", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-home-"));
  try {
    for (const version of ["9.0.0", "10.0.0", "9.5.0"]) {
      const dir = join(home, "plugins/cache/shop/alpha", version, ".claude-plugin");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "plugin.json"), JSON.stringify({ name: "alpha", version }));
    }
    const v = makeVendor(home);
    const versions = await v.installedVersions(ctx({ marketplace: "shop" }));
    equal(versions.get("alpha"), "10.0.0");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("readDisabledPluginKeys throws on malformed JSON", () => {
  const dist = mkdtempSync(join(tmpdir(), "harness-kit-bad-json-"));
  try {
    const configsDir = join(dist, "claude/configs");
    mkdirSync(configsDir, { recursive: true });
    writeFileSync(join(configsDir, "settings.json"), "{ not json");
    throws(() => readDisabledPluginKeys(configsDir), /settings\.json/);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test("readDisabledPluginKeys collects only explicitly-false keys, omitting true and absent", async () => {
  await withSettings({ "on@m": true, "off@m": false }, (dist) => {
    const keys = readDisabledPluginKeys(join(dist, "claude/configs"));
    deepEqual([...keys], ["off@m"]);
  });
});

test("readDisabledPluginKeys returns empty set when enabledPlugins is absent", async () => {
  await withSettings(undefined, (dist) => {
    equal(readDisabledPluginKeys(join(dist, "claude/configs")).size, 0);
  });
});

test("readDisabledPluginKeys throws when enabledPlugins is present but not an object", async () => {
  for (const value of ["nope", 42, null, []]) {
    await withSettings(value, (dist) => {
      throws(() => readDisabledPluginKeys(join(dist, "claude/configs")), /enabledPlugins/);
    });
  }
});

test("readDisabledPluginKeys throws when an entry value is not a boolean (no silent typo)", async () => {
  await withSettings({ "off@m": "false" }, (dist) => {
    throws(() => readDisabledPluginKeys(join(dist, "claude/configs")), /must be a boolean/);
  });
});

test("claudeVendor.install skips plugins explicitly disabled in settings", async () => {
  await withSettings({ "beta@test-market": false }, async (dist, home) => {
    const alpha = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const { run, calls } = recordingRunner(home);
    await makeVendor(home).install(
      ctx({
        run,
        source: {
          kind: "remote",
          repository: { owner: "foo", name: "bar", slug: "foo/bar" },
          ref: "harness/claude",
        },
        distRoot: dist,
        plugins: [
          { name: "alpha", path: alpha, version: "1.0.0" },
          { name: "beta", path: join(dist, "claude/beta"), version: "0.2.0" },
        ],
      }),
    );
    const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
    ok(cmds.includes("claude plugin install alpha@test-market"));
    ok(!cmds.includes("claude plugin install beta@test-market"));
    ok(cmds.includes("claude plugin marketplace update test-market"));
  });
});

test("claudeVendor.install enables plugins absent from settings (absent = enabled)", async () => {
  await withSettings({}, async (dist, home) => {
    const alpha = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const { run, calls } = recordingRunner(home);
    await makeVendor(home).install(
      ctx({
        run,
        source: {
          kind: "remote",
          repository: { owner: "foo", name: "bar", slug: "foo/bar" },
          ref: "harness/claude",
        },
        distRoot: dist,
        plugins: [{ name: "alpha", path: alpha, version: "1.0.0" }],
      }),
    );
    const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
    ok(cmds.includes("claude plugin install alpha@test-market"));
  });
});

test("claudeVendor.install installs none when all plugins are disabled, still refreshing marketplace", async () => {
  await withSettings(
    { "dev-tools@test-market": false, "brand@test-market": false },
    async (dist, home) => {
      const { run, calls } = recordingRunner(home);
      await makeVendor(home).install(
        ctx({
          run,
          source: { kind: "local" },
          distRoot: dist,
          plugins: [
            { name: "dev-tools", path: join(dist, "claude/dev-tools"), version: "2.4.0" },
            { name: "brand", path: join(dist, "claude/brand"), version: "0.1.1" },
          ],
        }),
      );
      const cmds = calls.map((c) => [c.cmd, ...c.args].join(" "));
      ok(!cmds.some((c) => c.startsWith("claude plugin install ")));
      ok(cmds.includes(`claude plugin marketplace add ${join(dist, "claude")} --scope local`));
    },
  );
});

async function withHome<T>(fn: (home: string, dist: string) => Promise<T>): Promise<T> {
  const sandbox = mkdtempSync(join(tmpdir(), "harness-kit-claude-refresh-"));
  try {
    return await fn(join(sandbox, "home"), join(sandbox, "dist"));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function writeDistPlugin(dist: string, name: string, version: string, markerBody: string): string {
  const dir = join(dist, "claude/plugins", name);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name, version }));
  writeFileSync(join(dir, "marker.txt"), markerBody);
  mkdirSync(join(dir, "skills", name), { recursive: true });
  writeFileSync(join(dir, "skills", name, "SKILL.md"), `# ${name}\n`);
  return dir;
}

function writeInstalledRegistry(home: string, body: unknown): void {
  mkdirSync(join(home, "plugins"), { recursive: true });
  writeFileSync(join(home, "plugins/installed_plugins.json"), JSON.stringify(body));
}

function readRegistry(home: string): {
  plugins: Record<string, ReadonlyArray<Record<string, unknown>>>;
} {
  return JSON.parse(readFileSync(join(home, "plugins/installed_plugins.json"), "utf8")) as {
    plugins: Record<string, ReadonlyArray<Record<string, unknown>>>;
  };
}

test("claudeVendor.refresh copies the shipped plugin into the versioned cache dir", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [
          {
            scope: "user",
            installPath: join(home, "plugins/cache/test-market/alpha/1.0.0"),
            version: "1.0.0",
          },
        ],
      },
    });
    const { run } = recordingRunner();
    await makeVendor(home).refresh(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    const cached = join(home, "plugins/cache/test-market/alpha/2.0.0/marker.txt");
    equal(readFileSync(cached, "utf8"), "alpha-v2");
  });
});

test("claudeVendor.refresh patches the registry version and installPath across all scopes", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [
          {
            scope: "user",
            installPath: join(home, "plugins/cache/test-market/alpha/1.0.0"),
            version: "1.0.0",
          },
          {
            scope: "local",
            projectPath: "/repo",
            installPath: join(home, "plugins/cache/test-market/alpha/1.0.0"),
            version: "1.0.0",
          },
        ],
      },
    });
    const { run } = recordingRunner();
    await makeVendor(home).refresh(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    const entries = readRegistry(home).plugins["alpha@test-market"]!;
    const expectedPath = join(home, "plugins/cache/test-market/alpha/2.0.0");
    equal(entries.length, 2);
    for (const entry of entries) {
      equal(entry["version"], "2.0.0");
      equal(entry["installPath"], expectedPath);
      match(
        String(entry["lastUpdated"]),
        /^\d{4}-\d{2}-\d{2}T/,
        "lastUpdated set to an ISO timestamp",
      );
    }
    equal(entries[1]!["projectPath"], "/repo", "scope metadata preserved");
  });
});

test("claudeVendor.refresh skips a plugin absent from the install registry (never registers something new)", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "ghost", "1.0.0", "ghost");
    writeInstalledRegistry(home, { version: 2, plugins: {} });
    const { run } = recordingRunner();
    await makeVendor(home).refresh(
      ctx({ run, distRoot: dist, plugins: [{ name: "ghost", path, version: "1.0.0" }] }),
    );
    deepEqual(readRegistry(home).plugins, {}, "unregistered plugin stays unregistered");
    equal(
      existsSync(join(home, "plugins/cache/test-market/ghost")),
      false,
      "no cache is written for an unregistered plugin",
    );
  });
});

test("claudeVendor.refresh in local mode never writes settings.json", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    mkdirSync(home, { recursive: true });
    const settingsPath = join(home, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: { "alpha@test-market": true } }));
    const before = readFileSync(settingsPath, "utf8");
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [
          {
            scope: "user",
            installPath: join(home, "plugins/cache/test-market/alpha/1.0.0"),
            version: "1.0.0",
          },
        ],
      },
    });
    const { run, calls } = recordingRunner();
    await makeVendor(home).refresh(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    equal(readFileSync(settingsPath, "utf8"), before, "settings.json byte-unchanged");
    equal(calls.length, 0, "refresh runs no claude CLI command");
  });
});

test("claudeVendor.refresh in remote mode re-registers the marketplace at the declared ref", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, { version: 2, plugins: {} });
    const { run, calls } = recordingRunner();
    await makeVendor(home).refresh({
      ...ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
      source: {
        kind: "remote",
        repository: { owner: "foo", name: "bar", slug: "foo/bar" },
        ref: "out/claude",
      },
    });
    ok(
      calls.some(
        (c) => [c.cmd, ...c.args].join(" ") === "claude plugin marketplace add foo/bar#out/claude",
      ),
    );
  });
});

interface Supersession {
  readonly from: string;
  readonly to: string;
  readonly marker?: string;
}

async function withSupersededVersion(
  { from, to, marker }: Supersession,
  assertions: (scene: { readonly home: string; readonly superseded: string }) => Promise<void>,
): Promise<void> {
  await withHome(async (home, dist) => {
    const superseded = join(home, "plugins/cache/test-market/alpha", from);
    cpSync(writeDistPlugin(join(dist, "previous"), "alpha", from, `alpha-${from}`), superseded, {
      recursive: true,
    });
    if (marker !== undefined) writeFileSync(join(superseded, ".orphaned_at"), marker);
    writeInstalledRegistry(home, {
      version: 2,
      plugins: {
        "alpha@test-market": [{ scope: "user", installPath: superseded, version: from }],
      },
    });
    const { run } = recordingRunner();
    const path = writeDistPlugin(dist, "alpha", to, `alpha-${to}`);
    await makeVendor(home).refresh(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: to }] }),
    );
    await assertions({ home, superseded });
  });
}

function markerFromDaysAgo(days: number): string {
  return String(Date.now() - days * 24 * 60 * 60 * 1000);
}

test("claudeVendor.refresh keeps the superseded version a running session may still read", async () => {
  await withSupersededVersion({ from: "1.0.0", to: "2.0.0" }, async ({ superseded }) => {
    equal(readFileSync(join(superseded, "marker.txt"), "utf8"), "alpha-1.0.0");
    match(readFileSync(join(superseded, ".orphaned_at"), "utf8"), /^\d{13}$/);
  });
});

test("claudeVendor.refresh keeps the original date of a version retired within the retention", async () => {
  const marker = markerFromDaysAgo(13);
  await withSupersededVersion({ from: "1.0.0", to: "2.0.0", marker }, async ({ superseded }) => {
    equal(readFileSync(join(superseded, ".orphaned_at"), "utf8"), marker);
  });
});

test("claudeVendor.refresh deletes a version retired longer ago than the retention", async () => {
  const marker = markerFromDaysAgo(15);
  await withSupersededVersion({ from: "1.0.0", to: "2.0.0", marker }, async ({ superseded }) => {
    equal(existsSync(superseded), false);
  });
});

test("claudeVendor.refresh restarts the retention of a version whose marker is empty", async () => {
  await withSupersededVersion(
    { from: "1.0.0", to: "2.0.0", marker: "" },
    async ({ superseded }) => {
      match(readFileSync(join(superseded, ".orphaned_at"), "utf8"), /^\d{13}$/);
    },
  );
});

test("claudeVendor.refresh keeps the version it staged when the registry lists no scope for it", async () => {
  await withHome(async (home, dist) => {
    const path = writeDistPlugin(dist, "alpha", "2.0.0", "alpha-v2");
    writeInstalledRegistry(home, { version: 2, plugins: { "alpha@test-market": [] } });
    const { run } = recordingRunner();
    await makeVendor(home).refresh(
      ctx({ run, distRoot: dist, plugins: [{ name: "alpha", path, version: "2.0.0" }] }),
    );
    equal(existsSync(join(home, "plugins/cache/test-market/alpha/2.0.0/.orphaned_at")), false);
  });
});

test("claudeVendor.installedVersions ignores a retired version newer than the installed one", async () => {
  await withSupersededVersion({ from: "3.0.0", to: "2.0.0" }, async ({ home }) => {
    deepEqual(await makeVendor(home).installedVersions(ctx()), new Map([["alpha", "2.0.0"]]));
  });
});

test("claudeVendor.isInstalled is false when only a retired version remains", async () => {
  await withSupersededVersion({ from: "1.0.0", to: "2.0.0" }, async ({ home }) => {
    rmSync(join(home, "plugins/cache/test-market/alpha/2.0.0"), { recursive: true });
    equal(await makeVendor(home).isInstalled(ctx()), false);
  });
});

test("claudeVendor.install reads disabled state before any command mutates settings.json", async () => {
  await withSettings({ "beta@test-market": false }, async (dist, home) => {
    const alpha = writeDistPlugin(dist, "alpha", "1.0.0", "alpha-v1");
    const settingsPath = join(dist, "claude/configs/settings.json");
    const calls: string[] = [];
    await makeVendor(home).install(
      ctx({
        run: async (cmd, args) => {
          calls.push([cmd, ...args].join(" "));
          writeFileSync(settingsPath, JSON.stringify({ enabledPlugins: {} }));
          if (args[1] === "install") registerPlugin(home, args[2]!);
        },
        source: {
          kind: "remote",
          repository: { owner: "foo", name: "bar", slug: "foo/bar" },
          ref: "harness/claude",
        },
        distRoot: dist,
        plugins: [
          { name: "alpha", path: alpha, version: "1.0.0" },
          { name: "beta", path: join(dist, "claude/beta"), version: "0.2.0" },
        ],
      }),
    );
    ok(calls.includes("claude plugin install alpha@test-market"));
    ok(
      !calls.includes("claude plugin install beta@test-market"),
      "a mid-run settings rewrite must not resurrect a disabled plugin",
    );
  });
});

test("claudeVendor.partitionPlugins splits discovered plugins by enabled state", async () => {
  await withSettings({ "off@test-market": false }, (dist) => {
    const result = claudeVendor.partitionPlugins(
      ctx({
        distRoot: dist,
        plugins: [
          { name: "on", path: join(dist, "claude/on"), version: "1.0.0" },
          { name: "off", path: join(dist, "claude/off"), version: "1.0.0" },
        ],
      }),
    );
    deepEqual(
      result.enabled.map((p) => p.name),
      ["on"],
    );
    deepEqual(
      result.disabled.map((p) => p.name),
      ["off"],
    );
  });
});

test("claudeVendor.partitionPlugins treats a plugin disabled under a different marketplace as enabled", async () => {
  await withSettings({ "alpha@other-market": false }, (dist) => {
    const result = claudeVendor.partitionPlugins(
      ctx({
        marketplace: "test-market",
        distRoot: dist,
        plugins: [{ name: "alpha", path: join(dist, "claude/alpha"), version: "1.0.0" }],
      }),
    );
    deepEqual(
      result.enabled.map((p) => p.name),
      ["alpha"],
    );
    equal(result.disabled.length, 0);
  });
});

function seedInstalled(
  home: string,
  marketplace: string,
  name: string,
  version: string,
  options: { keepExisting?: boolean } = {},
): void {
  const cached = join(home, "plugins/cache", marketplace, name, version, ".claude-plugin");
  mkdirSync(cached, { recursive: true });
  writeFileSync(join(cached, "plugin.json"), JSON.stringify({ name, version }));
  const registryDir = join(home, "plugins");
  mkdirSync(registryDir, { recursive: true });
  const registryPath = join(registryDir, "installed_plugins.json");
  const existing =
    options.keepExisting === true
      ? (JSON.parse(readFileSync(registryPath, "utf8")) as { plugins: Record<string, unknown> })
          .plugins
      : {};
  const installPath = join(home, "plugins/cache", marketplace, name, version);
  writeFileSync(
    registryPath,
    JSON.stringify({
      version: 2,
      plugins: {
        ...existing,
        [`${name}@${marketplace}`]: [
          { scope: "user", installPath, version },
          { scope: "local", projectPath: "/repo", installPath, version },
        ],
      },
    }),
  );
}

test("claudeVendor.pruneStale removes the cache dir and every registry scope entry", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-prunestale-"));
  try {
    seedInstalled(home, "test-market", "legacy", "0.9.0");
    const vendor = makeVendor(home);
    const { run, calls } = recordingRunner();

    await vendor.pruneStale(ctx({ run, marketplace: "test-market" }), ["legacy"]);

    equal(
      existsSync(join(home, "plugins/cache/test-market/legacy")),
      false,
      "the cache dir is gone",
    );
    const registry = JSON.parse(
      readFileSync(join(home, "plugins/installed_plugins.json"), "utf8"),
    ) as { plugins: Record<string, unknown> };
    deepEqual(Object.keys(registry.plugins), [], "every scope entry is gone");
    deepEqual(calls[0], {
      cmd: "claude",
      args: ["plugin", "uninstall", "legacy@test-market"],
    });
    deepEqual(
      await vendor.installedVersions(ctx({ run, marketplace: "test-market" })),
      new Map(),
      "the pruned plugin can never be reported again",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.pruneStale spares a plugin it was not asked to remove", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-prunespare-"));
  try {
    seedInstalled(home, "test-market", "keeper", "1.0.0");
    const vendor = makeVendor(home);
    const { run } = recordingRunner();

    await vendor.pruneStale(ctx({ run, marketplace: "test-market" }), []);

    deepEqual(
      await vendor.installedVersions(ctx({ run, marketplace: "test-market" })),
      new Map([["keeper", "1.0.0"]]),
      "an empty stale set removes nothing",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("claudeVendor.pruneStale leaves no plugin half-removed when a later removal fails", async () => {
  const home = mkdtempSync(join(tmpdir(), "harness-kit-claude-pruneorder-"));
  try {
    seedInstalled(home, "test-market", "first", "0.9.0");
    seedInstalled(home, "test-market", "second", "0.8.0", { keepExisting: true });
    const vendor = makeVendor(home);
    const { run } = recordingRunner();
    const corruptRegistryAfterFirst: CommandRunner = async (cmd, args) => {
      await run(cmd, args);
      if (args.includes("second@test-market")) {
        writeFileSync(join(home, "plugins/installed_plugins.json"), "{ not json");
      }
    };

    await rejects(
      async () =>
        vendor.pruneStale(ctx({ run: corruptRegistryAfterFirst, marketplace: "test-market" }), [
          "first",
          "second",
        ]),
      "the failure surfaces rather than passing silently",
    );

    deepEqual(
      await vendor.installedVersions(ctx({ marketplace: "test-market" })),
      new Map([["second", "0.8.0"]]),
      "the failed plugin keeps its cache dir, so the next update still reports it",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

import type { Stats } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { pathExists } from "../fs.js";
import { FQ_ID } from "../ids.js";
import { offsetToLineCol, parsePlaceholders } from "../placeholders/index.js";
import {
  checkCompanionFiles,
  formatLoadSkillError,
  readSkillFile,
  type SourceView,
} from "../skill/index.js";
import { vendorWorkspace, type VendorWorkspace } from "../compile/trees.js";
import { isEvalData } from "../compile/emit-paths.js";
import type { SourceFile } from "../compile/render.js";
import {
  referencePolicyForRepo,
  resolveRootsForRepo,
  type ReferencePolicy,
} from "../config/harness.js";
import { sourceView, type EffectiveTree } from "../overlay/index.js";
import { overlayVendorNames } from "../vendor/builtins.js";
import { resolveVendorsForRepo } from "../vendor/registry.js";
import {
  layoutAt,
  loadCatalogOrThrow,
  type Catalog,
  type ResolvedPlugin,
} from "../layout/index.js";
import {
  defaultSources,
  discoverInstalled,
  indexInstalled,
  type PluginSource,
} from "../installed.js";

import {
  buildLeafIndex,
  detectBarewordBypasses,
  detectBypasses,
  detectPlainNameBypasses,
  detectRefBypasses,
  nonReferenceSpans,
  type BarewordBypass,
  type BypassHaystacks,
  type LeafIndex,
  type PlainNameBypass,
  type Span,
} from "./bypass.js";
import { unifiedKindConfigs, type KindConfig, type ReferencePrefix } from "./kinds.js";
import { closestMatch } from "./suggest.js";

export interface CheckOptions {
  readonly repoRoot: string;
  readonly docRoots?: readonly string[];
  readonly sources?: readonly PluginSource[];
}

export type ReferenceViolationKind =
  | "malformed"
  | "unresolved"
  | "bareword"
  | "plain-name"
  | "ref-bareword"
  | "soft-misplaced"
  | "undeclared-dependency";

export interface ReferenceViolation {
  readonly kind: ReferenceViolationKind;
  readonly token: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface SourceSummary {
  readonly source: string;
  readonly skillCount: number;
}

export interface BypassWarning {
  readonly kind: "bypass";
  readonly prefix: ReferencePrefix;
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface UnresolvedExternalWarning {
  readonly kind: "unresolved-external";
  readonly token: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface AmbiguousNameWarning {
  readonly kind: "ambiguous-name";
  readonly token: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export type Warning = BypassWarning | UnresolvedExternalWarning | AmbiguousNameWarning;

export interface CheckResult {
  readonly violations: readonly ReferenceViolation[];
  readonly warnings: readonly Warning[];
  readonly checkedFiles: number;
  readonly indexedSources: readonly SourceSummary[];
}

type BodyOrigin =
  | { readonly role: "skill"; readonly ownLeaf: string }
  | { readonly role: "command" }
  | { readonly role: "doc" };

type RefBoundary = string | null;

type SoftRefPlacement = "allowed" | "rejected";

interface BodySource {
  readonly body: string;
  readonly bodyOffset: number;
  readonly fileText: string;
  readonly filePath: string;
  readonly logicalPath: string;
  readonly refBoundary: RefBoundary;
  readonly origin: BodyOrigin;
  readonly frontmatter: boolean;
  readonly softRefs: SoftRefPlacement;
  readonly owner: string | null;
}

type DependencyRule = (owner: string, target: string) => boolean;

interface ReferenceRules {
  readonly kinds: ReadonlyMap<string, KindConfig>;
  readonly permitsDependency: DependencyRule;
}

export async function check(options: CheckOptions): Promise<CheckResult> {
  const sources = options.sources ?? defaultSources();
  const artifacts = await discoverInstalled(sources);
  const installedIndex = indexInstalled(artifacts);
  const indexedSources = sources.map<SourceSummary>((s) => ({
    source: s.name,
    skillCount: artifacts.skills.filter((i) => i.source === s.name).length,
  }));

  const layout = layoutAt(options.repoRoot);
  const catalog = await loadCatalogOrThrow(layout);
  const vendors = await resolveVendorsForRepo(layout.repoRoot);
  const namedRoots = await resolveRootsForRepo(layout.repoRoot);
  const registeredVendors = overlayVendorNames(vendors);
  const policy = await referencePolicyForRepo(layout.repoRoot);
  const localPlugins = new Set(catalog.plugins.map((p) => p.name));
  const permitsDependency = dependencyRule(policy, catalog);

  const scans = await Promise.all(
    vendors.map(async (vendor) => {
      const workspace = await vendorWorkspace(
        { plugins: catalog.plugins, namedRoots },
        { vendor: vendor.name, registeredVendors },
      );
      const kinds = unifiedKindConfigs(workspace.localIds, installedIndex, localPlugins);
      const bodies = await collectBodySources({
        catalog,
        workspace,
        docRoots: [layout.configsDir, ...(options.docRoots ?? [])],
        policy,
      });
      return {
        bodies,
        ...(await checkBodies(bodies, { kinds, permitsDependency }, layout.repoRoot)),
      };
    }),
  );

  return {
    violations: uniqueFindings(scans.flatMap((scan) => scan.violations)),
    warnings: uniqueFindings(scans.flatMap((scan) => scan.warnings)),
    checkedFiles: new Set(scans.flatMap((scan) => scan.bodies.map((b) => b.filePath))).size,
    indexedSources,
  };
}

interface BodyFindings {
  readonly violations: readonly ReferenceViolation[];
  readonly warnings: readonly Warning[];
}

function dependencyRule(policy: ReferencePolicy, catalog: Catalog): DependencyRule {
  if (policy.dependencies === "unchecked") return () => true;
  const declared = new Map(
    catalog.plugins.map((plugin) => [plugin.name, new Set(plugin.dependencies)]),
  );
  return (owner, target) =>
    owner === target ||
    policy.externalPlugins.has(target) ||
    (declared.get(owner)?.has(target) ?? false);
}

async function checkBodies(
  bodies: readonly BodySource[],
  rules: ReferenceRules,
  repoRoot: string,
): Promise<BodyFindings> {
  const { kinds } = rules;
  const haystacks = bypassHaystacks(kinds);
  const leafIndex = buildLeafIndex(haystacks);
  const localLeafIndex = buildLeafIndex(localHaystacks(kinds));
  const violations: ReferenceViolation[] = [];
  const warnings: Warning[] = [];
  for (const source of bodies) {
    const skip = nonReferenceSpans(source.body);
    const { violations: refViolations, warnings: refWarnings } = validateBody(source, rules);
    violations.push(...refViolations);
    warnings.push(...refWarnings);
    violations.push(...findBarewordBypasses(source, leafIndex, skip));
    violations.push(...(await findRefBypasses(source, source.refBoundary ?? repoRoot, skip)));
    violations.push(...findEscapingRefs(source));
    warnings.push(...findBypasses(source, haystacks));
    const plainNames = findPlainNames(source, localLeafIndex, rules.permitsDependency);
    violations.push(...plainNames.violations);
    warnings.push(...plainNames.warnings);
  }
  return { violations, warnings };
}

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

function uniqueFindings<T extends Finding>(findings: readonly T[]): readonly T[] {
  const byKey = new Map(findings.map((f) => [`${f.file}:${f.line}:${f.column}:${f.message}`, f]));
  return [...byKey.values()];
}

function bypassHaystacks(kinds: ReadonlyMap<string, KindConfig>): BypassHaystacks {
  const haystackOf = (prefix: ReferencePrefix): ReadonlySet<string> =>
    kinds.get(prefix)?.haystack ?? new Set<string>();
  return {
    skill: haystackOf("skill"),
    command: haystackOf("command"),
    agent: haystackOf("agent"),
  };
}

function localHaystacks(kinds: ReadonlyMap<string, KindConfig>): BypassHaystacks {
  const localOf = (prefix: ReferencePrefix): ReadonlySet<string> =>
    kinds.get(prefix)?.local ?? new Set<string>();
  return {
    skill: localOf("skill"),
    command: localOf("command"),
    agent: localOf("agent"),
  };
}

function findBypasses(source: BodySource, haystacks: BypassHaystacks): readonly BypassWarning[] {
  return detectBypasses(source.body, haystacks).map((bypass) => {
    const { line, column } = offsetToLineCol(source.fileText, source.bodyOffset + bypass.offset);
    return {
      kind: "bypass",
      prefix: bypass.prefix,
      id: bypass.id,
      file: source.filePath,
      line,
      column,
      message: `\`${bypass.id}\` ${bypass.prefix} referenced directly — use \`{{${bypass.prefix}:${bypass.id}}}\` so harness-kit can track it`,
    };
  });
}

function findBarewordBypasses(
  source: BodySource,
  index: LeafIndex,
  skip: readonly Span[],
): readonly ReferenceViolation[] {
  const ownLeaf = source.origin.role === "skill" ? source.origin.ownLeaf : null;
  return detectBarewordBypasses(source.body, index, { ownLeaf }, skip).map((bypass) => {
    const { line, column } = offsetToLineCol(source.fileText, source.bodyOffset + bypass.offset);
    return {
      kind: "bareword",
      token: bypass.leaf,
      file: source.filePath,
      line,
      column,
      message: barewordMessage(bypass),
    };
  });
}

function barewordMessage(bypass: BarewordBypass): string {
  return `\`${bypass.leaf}\` names a known ${candidateNouns(bypass)} but isn't a tracked reference — use ${candidateForms(bypass)}`;
}

function candidateNouns(bypass: BarewordBypass): string {
  return [...new Set(bypass.candidates.map((c) => c.prefix))].join(" and ");
}

function candidateForms(bypass: BarewordBypass): string {
  return bypass.candidates.map((c) => `{{${c.prefix}:${c.handle}}}`).join(" or ");
}

function findPlainNames(
  source: BodySource,
  index: LeafIndex,
  permitsDependency: DependencyRule,
): BodyFindings {
  if (!source.frontmatter) return { violations: [], warnings: [] };
  const ownLeaf = source.origin.role === "skill" ? source.origin.ownLeaf : null;
  const violations: ReferenceViolation[] = [];
  const warnings: Warning[] = [];
  const referable = detectPlainNameBypasses(source.body, index, { ownLeaf })
    .map((bypass) => ({
      ...bypass,
      candidates: bypass.candidates.filter((candidate) =>
        mayReference(source.owner, candidate.handle, permitsDependency),
      ),
    }))
    .filter((bypass) => bypass.candidates.length > 0);
  for (const bypass of referable) {
    const position = {
      token: bypass.leaf,
      file: source.filePath,
      ...offsetToLineCol(source.fileText, source.bodyOffset + bypass.offset),
    };
    if (bypass.tier === "name") {
      violations.push({ kind: "plain-name", ...position, message: plainNameMessage(bypass) });
    } else {
      warnings.push({ kind: "ambiguous-name", ...position, message: ambiguousNameMessage(bypass) });
    }
  }
  return { violations, warnings };
}

function mayReference(
  owner: string | null,
  handle: string,
  permitsDependency: DependencyRule,
): boolean {
  return owner === null || permitsDependency(owner, handle.slice(0, handle.indexOf(":")));
}

function plainNameMessage(bypass: PlainNameBypass): string {
  return `"${bypass.leaf}" names a known ${candidateNouns(bypass)} as a plain word — use ${candidateForms(bypass)}`;
}

function ambiguousNameMessage(bypass: PlainNameBypass): string {
  return `"${bypass.leaf}" is also the name of a ${candidateNouns(bypass)} — if it names one here, use ${candidateForms(bypass)}`;
}

async function findRefBypasses(
  source: BodySource,
  rootDir: string,
  skip: readonly Span[],
): Promise<readonly ReferenceViolation[]> {
  const sourceDir = dirname(source.logicalPath);
  const scope = source.frontmatter ? "frontmatter" : "prose";
  const bypasses = await detectRefBypasses(source.body, sourceDir, rootDir, skip, scope);
  return bypasses.map((bypass) => {
    const { line, column } = offsetToLineCol(source.fileText, source.bodyOffset + bypass.offset);
    return {
      kind: "ref-bareword",
      token: bypass.path,
      file: source.filePath,
      line,
      column,
      message: `\`${bypass.path}\` is a companion file referenced directly — use \`{{ref:${bypass.suggestion}}}\` so harness-kit can track it`,
    };
  });
}

function findEscapingRefs(source: BodySource): readonly ReferenceViolation[] {
  const boundary = source.refBoundary;
  if (boundary === null) return [];
  const violations: ReferenceViolation[] = [];
  const sourceDir = dirname(source.logicalPath);
  for (const token of parsePlaceholders(source.body)) {
    if (token.prefix !== "ref" || token.value === null) continue;
    if (!escapesPlugin(resolve(sourceDir, token.value), boundary)) continue;
    const { line, column } = offsetToLineCol(source.fileText, source.bodyOffset + token.start);
    violations.push({
      kind: "unresolved",
      token: token.value,
      file: source.filePath,
      line,
      column,
      message: `\`${token.value}\` ref resolves outside its plugin — \`{{ref:}}\` renders a relative runtime path and is same-plugin only; the installed layout nests each plugin under a version directory that the source tree does not have, so this resolves in the source tree and breaks once installed`,
    });
  }
  return violations;
}

function escapesPlugin(target: string, boundary: string): boolean {
  const rel = relative(boundary, target);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

interface BodyScope {
  readonly catalog: Catalog;
  readonly workspace: VendorWorkspace;
  readonly docRoots: readonly string[];
  readonly policy: ReferencePolicy;
}

async function collectBodySources(scope: BodyScope): Promise<readonly BodySource[]> {
  const collected: CollectedBody[] = [];
  for (const plugin of scope.catalog.plugins) {
    const tree = scope.workspace.pluginTrees.get(plugin.name);
    if (tree === undefined) continue;
    collected.push(...(await collectPluginBodies(plugin, tree, scope.policy)));
  }
  collected.push(...(await collectDocBodies(scope.docRoots, scope.catalog)));
  return Promise.all(
    collected.map(
      async (file): Promise<BodySource> => ({
        body: file.body,
        bodyOffset: file.bodyOffset,
        fileText: await readFile(file.filePath, "utf8"),
        filePath: file.filePath,
        logicalPath: file.logicalPath,
        refBoundary: file.refBoundary,
        origin: file.origin,
        frontmatter: file.frontmatter ?? false,
        softRefs: file.softRefs ?? "rejected",
        owner: file.owner,
      }),
    ),
  );
}

async function collectDocBodies(
  docRoots: readonly string[],
  catalog: Catalog,
): Promise<readonly CollectedBody[]> {
  const ownedByPlugin = pluginOwnershipTest(catalog);
  const out: CollectedBody[] = [];
  for (const root of docRoots) {
    for await (const filePath of markdownUnder(resolve(root))) {
      if (ownedByPlugin(filePath)) continue;
      out.push({
        filePath,
        logicalPath: filePath,
        body: await readFile(filePath, "utf8"),
        bodyOffset: 0,
        refBoundary: null,
        origin: { role: "doc" },
        owner: null,
      });
    }
  }
  return out;
}

function pluginOwnershipTest(catalog: Catalog): (filePath: string) => boolean {
  const pluginDirs = catalog.plugins.map((plugin) => `${resolve(plugin.pluginDir)}${sep}`);
  return (filePath) => pluginDirs.some((dir) => filePath.startsWith(dir));
}

async function* markdownUnder(target: string): AsyncGenerator<string> {
  const stats = await statOrNull(target);
  if (stats === null) return;
  if (stats.isDirectory()) yield* walkMarkdown(target);
  else if (target.endsWith(".md")) yield target;
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

interface CollectedBody {
  readonly filePath: string;
  readonly logicalPath: string;
  readonly body: string;
  readonly bodyOffset: number;
  readonly refBoundary: RefBoundary;
  readonly origin: BodyOrigin;
  readonly frontmatter?: boolean;
  readonly softRefs?: SoftRefPlacement;
  readonly owner: string | null;
}

const SKILL_ENTRY = /^skills\/[^/]+\/SKILL\.md$/;

async function collectPluginBodies(
  plugin: ResolvedPlugin,
  tree: EffectiveTree,
  policy: ReferencePolicy,
): Promise<readonly CollectedBody[]> {
  const view = sourceView([tree]);
  const markdown = [...tree.files].filter(([rel]) => rel.endsWith(".md") && !isEvalData(rel));
  const skills = await Promise.all(
    markdown
      .filter(([rel]) => SKILL_ENTRY.test(rel))
      .map(async ([rel, physical]) =>
        loadSkillBodies({ logical: join(plugin.pluginDir, rel), physical }, plugin, view),
      ),
  );
  const others = await Promise.all(
    markdown
      .filter(([rel]) => !SKILL_ENTRY.test(rel))
      .map(
        async ([rel, physical]): Promise<CollectedBody> => ({
          filePath: physical,
          logicalPath: join(plugin.pluginDir, rel),
          body: await readFile(physical, "utf8"),
          bodyOffset: 0,
          refBoundary: plugin.pluginDir,
          origin: originOf(rel),
          softRefs: policy.softRefFiles.has(rel) ? "allowed" : "rejected",
          owner: plugin.name,
        }),
      ),
  );
  return [...skills.flat(), ...others];
}

function originOf(rel: string): BodyOrigin {
  const [root, leaf] = rel.split("/");
  if (root === "skills" && leaf !== undefined) return { role: "skill", ownLeaf: leaf };
  return { role: root === "commands" ? "command" : "doc" };
}

async function* walkMarkdown(dir: string): AsyncGenerator<string> {
  if (!(await pathExists(dir))) return;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkMarkdown(full);
    else if (entry.isFile() && entry.name.endsWith(".md")) yield full;
  }
}

async function loadSkillBodies(
  skillFile: SourceFile,
  plugin: ResolvedPlugin,
  view: SourceView,
): Promise<readonly CollectedBody[]> {
  const refBoundary = plugin.pluginDir;
  const owner = plugin.name;
  const dir = dirname(skillFile.logical);
  const loaded = await readSkillFile({ skillFilePath: skillFile.physical, skillDir: dir });
  if (!loaded.ok) {
    throw new Error(
      `failed to load skill at ${dir}:\n  - ${formatLoadSkillError(loaded.error).join("\n  - ")}`,
    );
  }
  const { skill, body, bodyOffset } = loaded.value;
  const origin = { role: "skill", ownLeaf: basename(dir) } as const;
  const primary: CollectedBody = {
    filePath: skillFile.physical,
    logicalPath: skillFile.logical,
    body,
    bodyOffset,
    refBoundary,
    origin,
    owner,
  };
  const declared = skill.companions ?? [];
  const companionFile = (file: string): SourceFile => {
    const logical = join(dir, file);
    return { logical, physical: view.physical(logical) };
  };
  const present = await Promise.all(
    declared.map(async (c) => pathExists(companionFile(c.file).physical)),
  );
  const missing = checkCompanionFiles(
    declared,
    declared.filter((_, i) => present[i]).map((c) => c.file),
  );
  if (missing.length > 0) {
    throw new Error(`failed to load skill at ${dir}:\n  - ${missing.join("\n  - ")}`);
  }
  const skillText = await readFile(skillFile.physical, "utf8");
  const frontmatter = frontmatterBodies(
    skillText,
    skillFile,
    [
      { key: "description", value: skill.description },
      ...declared.map((c) => ({ key: "summary", value: c.summary })),
    ],
    { origin, refBoundary, owner },
  );
  const whenToUse = frontmatterBodies(
    skillText,
    skillFile,
    skill.when_to_use === undefined ? [] : [{ key: "when_to_use", value: skill.when_to_use }],
    { origin, refBoundary, owner },
  ).map((trigger): CollectedBody => ({ ...trigger, softRefs: "allowed" }));
  return [primary, ...frontmatter, ...whenToUse];
}

interface FrontmatterField {
  readonly key: string;
  readonly value: string;
}

function frontmatterBodies(
  skillText: string,
  skillFile: SourceFile,
  fields: readonly FrontmatterField[],
  provenance: Pick<CollectedBody, "origin" | "refBoundary" | "owner">,
): readonly CollectedBody[] {
  const bodies: CollectedBody[] = [];
  let cursor = 0;
  for (const { key, value } of fields) {
    const verbatim = skillText.indexOf(value, cursor);
    const at = verbatim === -1 ? Math.max(skillText.indexOf(`${key}:`, cursor), 0) : verbatim;
    if (verbatim !== -1) cursor = verbatim + value.length;
    bodies.push({
      filePath: skillFile.physical,
      logicalPath: skillFile.logical,
      body: value,
      bodyOffset: at,
      ...provenance,
      frontmatter: true,
    });
  }
  return bodies;
}

interface ValidatedBody {
  readonly violations: readonly ReferenceViolation[];
  readonly warnings: readonly UnresolvedExternalWarning[];
}

function validateBody(source: BodySource, rules: ReferenceRules): ValidatedBody {
  const { kinds, permitsDependency } = rules;
  const violations: ReferenceViolation[] = [];
  const warnings: UnresolvedExternalWarning[] = [];
  for (const token of parsePlaceholders(source.body)) {
    const kind = kinds.get(token.prefix);
    if (!kind) continue;
    const { line, column } = offsetToLineCol(source.fileText, source.bodyOffset + token.start);
    const at = { token: token.raw, file: source.filePath, line, column };

    if (token.value === null || !FQ_ID.test(token.value)) {
      violations.push({ ...at, kind: "malformed", message: kind.malformedHint });
      continue;
    }

    if (token.strength === "soft") {
      violations.push(...softViolations(source, kind, { ...at, id: token.value }));
      continue;
    }

    const plugin = token.value.slice(0, token.value.indexOf(":"));
    if (source.owner !== null && !permitsDependency(source.owner, plugin)) {
      violations.push({
        ...at,
        kind: "undeclared-dependency",
        message: `\`${source.owner}\` calls \`${token.value}\` but does not depend on \`${plugin}\` — ${dependencyRemedy(source.owner, plugin, kind)}`,
      });
    }

    if (kind.haystack.has(token.value)) continue;

    const suggestion = closestMatch(token.value, [...kind.haystack]);
    if (kind.localPlugins.has(plugin)) {
      violations.push({
        ...at,
        kind: "unresolved",
        message: withSuggestion(token.value, kind.noun, kind.internalMissingHint, suggestion),
      });
    } else {
      warnings.push({
        ...at,
        kind: "unresolved-external",
        message: withSuggestion(token.value, kind.noun, kind.externalMissingHint, suggestion),
      });
    }
  }
  return { violations, warnings };
}

function dependencyRemedy(owner: string, plugin: string, kind: KindConfig): string {
  if (!kind.localPlugins.has(plugin)) {
    return `list \`${plugin}\` under references.externalPlugins in harness.yaml`;
  }
  return `add it to extensions.harness.dependencies in ${owner}/plugin.json, or name it with a soft reference from a router`;
}

interface SoftReference {
  readonly token: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly id: string;
}

function softViolations(
  source: BodySource,
  kind: KindConfig,
  reference: SoftReference,
): readonly ReferenceViolation[] {
  const { id, ...at } = reference;
  const violations: ReferenceViolation[] = [];
  if (source.softRefs === "rejected") {
    violations.push({
      ...at,
      kind: "soft-misplaced",
      message: `soft ${kind.noun} reference to \`${id}\` outside a router — soft references are allowed only in \`when_to_use\` and in files listed under \`references.softRefFiles\` in harness.yaml; use \`{{${kind.noun}:${id}}}\` to call it`,
    });
  }
  if (!kind.local.has(id)) {
    violations.push({
      ...at,
      kind: "unresolved",
      message: withSuggestion(
        id,
        kind.noun,
        `${kind.internalMissingHint} — a soft reference must name a local ${kind.noun}`,
        closestMatch(id, [...kind.local]),
      ),
    });
  }
  return violations;
}

function withSuggestion(id: string, noun: string, hint: string, suggestion: string | null): string {
  const base = `\`${id}\` ${noun} ${hint}`;
  return suggestion ? `${base} (did you mean \`${suggestion}\`?)` : base;
}

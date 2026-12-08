import { FQ_ID } from "../ids.js";
import { softPrefix, type Validator, type ValidatorRegistry } from "../placeholders/index.js";
import type { Companion } from "../skill/index.js";
import type { InstalledIndex } from "../installed.js";
import type { LocalIds } from "../layout/index.js";
import { REFERENCE_PREFIXES, type ReferencePrefix } from "../check/kinds.js";

import { COMPANIONS_PREFIX, renderCompanions } from "./frontmatter.js";
import { unemittedSegment } from "./emit-paths.js";

interface KindResolution {
  readonly haystack: ReadonlySet<string>;
  readonly render: (id: string) => string;
}

export function buildRegistry(
  companions: readonly Companion[] | undefined,
  localIds: LocalIds,
  installedIndex: InstalledIndex,
  existingRefs: ReadonlySet<string>,
  skillDir: string,
): ValidatorRegistry {
  const registry: Record<string, Validator> = {
    ref: (value) => {
      if (value === null) return { ok: false, error: "expected `{{ref:<relative-path>}}`" };
      const unemitted = unemittedSegment(value);
      if (unemitted !== undefined) {
        return {
          ok: false,
          error: `ref "${value}" targets "${unemitted}" which the compiler will not emit to dist — a {{ref:}} renders a runtime path/link, so its target must ship; use {{include:}} to inline build-time-only files instead`,
        };
      }
      if (!existingRefs.has(value)) {
        return { ok: false, error: `ref "${value}" not found relative to skill at ${skillDir}` };
      }
      return { ok: true, rendered: `\`${value}\`` };
    },
    [COMPANIONS_PREFIX]: () => {
      if (!companions?.length) {
        return { ok: false, error: "no companions are declared on this skill" };
      }
      return { ok: true, rendered: renderCompanions(companions) };
    },
  };
  for (const prefix of REFERENCE_PREFIXES) {
    registry[prefix] = referenceValidator(prefix, resolutionFor(prefix, localIds, installedIndex));
    registry[softPrefix(prefix)] = softReferenceValidator(prefix, localKindIds(prefix, localIds));
  }
  return registry;
}

function resolutionFor(
  prefix: ReferencePrefix,
  localIds: LocalIds,
  installedIndex: InstalledIndex,
): KindResolution {
  switch (prefix) {
    case "skill":
      return {
        render: (id) => `\`${id}\``,
        haystack: union(localIds.skills, installedIndex.skills.keys()),
      };
    case "command":
      return {
        render: (id) => `\`/${id}\``,
        haystack: union(localIds.commands, installedIndex.commands.keys()),
      };
    case "agent":
      return {
        render: (id) => `\`${id}\``,
        haystack: union(localIds.agents, installedIndex.agents.keys()),
      };
  }
}

function localKindIds(prefix: ReferencePrefix, localIds: LocalIds): ReadonlySet<string> {
  switch (prefix) {
    case "skill":
      return localIds.skills;
    case "command":
      return localIds.commands;
    case "agent":
      return localIds.agents;
  }
}

function union(local: ReadonlySet<string>, installed: Iterable<string>): ReadonlySet<string> {
  const merged = new Set(local);
  for (const id of installed) merged.add(id);
  return merged;
}

function referenceValidator(prefix: ReferencePrefix, kind: KindResolution): Validator {
  return (value) => {
    const parsed = parseId(prefix, value);
    if (!parsed.ok) return parsed;
    const { id } = parsed;
    if (kind.haystack.has(id)) {
      return { ok: true, rendered: kind.render(id) };
    }
    return {
      ok: true,
      rendered: kind.render(id),
      warnings: [
        `${prefix} id "${id}" — not a local ${prefix} and not found among installed plugins`,
      ],
    };
  };
}

type ParsedId =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly error: string };

function parseId(prefix: ReferencePrefix, value: string | null): ParsedId {
  if (value === null) {
    return { ok: false, error: `expected \`{{${prefix}:<plugin>:<${prefix}>}}\`` };
  }
  if (!FQ_ID.test(value)) {
    return {
      ok: false,
      error: `${prefix} id "${value}" must match <plugin>:<${prefix}> (kebab-case)`,
    };
  }
  return { ok: true, id: value };
}

function softReferenceValidator(prefix: ReferencePrefix, local: ReadonlySet<string>): Validator {
  return (value) => {
    const parsed = parseId(prefix, value);
    if (!parsed.ok) return parsed;
    const { id } = parsed;
    if (!local.has(id)) {
      return {
        ok: false,
        error: `soft ${prefix} reference "${id}" must name a ${prefix} in this marketplace`,
      };
    }
    return { ok: true, rendered: softRendering(prefix, id) };
  };
}

function softRendering(prefix: ReferencePrefix, id: string): string {
  const separator = id.indexOf(":");
  return `the ${id.slice(separator + 1)} ${prefix} in ${id.slice(0, separator)}, if installed`;
}

import { dump } from "js-yaml";

import { parsePlaceholders } from "../placeholders/index.js";
import { triggerText, type Companion, type Skill } from "../skill/index.js";

export const COMPANIONS_PREFIX = "companions";

export type SkillFrontmatter = (skill: Skill) => string;

export const extendedFrontmatter: SkillFrontmatter = (skill) =>
  frontmatterBlock([
    `name: ${skill.name}`,
    ...yamlLines({
      description: skill.description,
      when_to_use: skill.when_to_use,
      "user-invocable": skill["user-invocable"],
      "argument-hint": skill["argument-hint"],
    }),
    ...companionLines(skill),
  ]);

export const portableFrontmatter: SkillFrontmatter = (skill) =>
  frontmatterBlock([
    `name: ${skill.name}`,
    ...yamlLines({ description: triggerText(skill) }),
    ...companionLines(skill),
  ]);

function frontmatterBlock(lines: readonly string[]): string {
  return `---\n${lines.join("\n")}\n---\n\n`;
}

function yamlLines(fields: Readonly<Record<string, string | boolean | undefined>>): string[] {
  const declared = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(declared).length === 0) return [];
  return [dump(declared, { lineWidth: -1 }).trimEnd()];
}

function companionLines(skill: Skill): string[] {
  if (!skill.companions?.length) return [];
  return [dump({ companions: skill.companions }).trimEnd()];
}

export function renderCompanions(companions: readonly Companion[]): string {
  const bullets = companions.map((c) => `- \`${c.file}\` — ${c.summary}`).join("\n");
  return `## Companion files (read on demand)

${bullets}`;
}

export function checkCompanionsTokenParity(
  body: string,
  companions: readonly Companion[] | undefined,
): string[] {
  if (!companions?.length) return [];
  const hasToken = parsePlaceholders(body).some(
    (t) => t.prefix === COMPANIONS_PREFIX && t.value === null,
  );
  if (!hasToken) {
    return [`companions declared but body is missing the {{${COMPANIONS_PREFIX}}} placeholder`];
  }
  return [];
}

import { z } from "zod";

import { description, kebabName, singleLineString } from "../schema-primitives.js";

const RESERVED_COMPANION_FILENAMES: ReadonlySet<string> = new Set(["body.md", "SKILL.md"]);

export function isReservedCompanionFilename(name: string): boolean {
  return RESERVED_COMPANION_FILENAMES.has(name);
}

export const CompanionSchema = z.object({
  file: z
    .string()
    .regex(/^[a-z0-9-]+\.md$/, "companion file must be a kebab-case .md filename")
    .refine(
      (f) => !isReservedCompanionFilename(f),
      (f) => ({ message: `"${f}" is reserved and cannot be used as a companion filename` }),
    ),
  summary: singleLineString("companion summary"),
});

export type Companion = z.infer<typeof CompanionSchema>;

const TRIGGER_TEXT_LIMIT = 1024;

export const SkillSchema = z
  .object({
    name: kebabName,
    description,
    when_to_use: singleLineString("when_to_use").optional(),
    "user-invocable": z.boolean().optional(),
    "argument-hint": singleLineString("argument-hint").optional(),
    companions: z
      .array(CompanionSchema)
      .optional()
      .refine(
        (arr) => !arr || new Set(arr.map((c) => c.file)).size === arr.length,
        "companion files must be unique",
      ),
  })
  .strict()
  .refine((skill) => triggerText(skill).length <= TRIGGER_TEXT_LIMIT, {
    message: `description and when_to_use together cannot exceed ${TRIGGER_TEXT_LIMIT} characters`,
    path: ["when_to_use"],
  });

export type Skill = z.infer<typeof SkillSchema>;

interface Triggers {
  readonly description: string;
  readonly when_to_use?: string | undefined;
}

export function triggerText(skill: Triggers): string {
  if (skill.when_to_use === undefined) return skill.description;
  return `${skill.description} ${skill.when_to_use}`;
}

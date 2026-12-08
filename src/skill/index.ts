export {
  CompanionSchema,
  SkillSchema,
  isReservedCompanionFilename,
  triggerLimitError,
  triggerText,
} from "./schema.js";
export type { Companion, Skill } from "./schema.js";

export {
  SKILL_FILE,
  findSkillFile,
  formatLoadSkillError,
  loadSkill,
  readSkillFile,
} from "./source.js";
export type { LoadSkillError, LoadedSkill, SkillLocation } from "./source.js";

export { checkCompanionFiles } from "./invariants.js";

export { IDENTITY_VIEW, expandIncludes, formatIncludeError } from "./includes.js";
export type { ExpandedBody, IncludeError, IncludeRoots, SourceView } from "./includes.js";

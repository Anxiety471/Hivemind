/**
 * Emits the built-in agent skills the Go port serves, from the TypeScript module that owns them:
 * `BUILTIN_AGENT_SKILLS` in packages/adapters/src/tools/builtin-skills.prompt.ts. Each entry is
 * one SKILL.md recipe (name, description, and the exact buildSkillMd output as content), which Go
 * embeds and serves from testdata/builtin-skills.json. The file is never edited by hand; the guard
 * `builtin_guard_test.go` regenerates it and fails when it is stale, so a TypeScript change to a
 * skill (a wording fix, an alias in the frontmatter, a new body step) cannot ship without the Go
 * answer moving with it.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/builtinskills-fixture.mts \
 *     > apps/api-go/internal/procedures/agentskills/testdata/builtin-skills.json
 */
import { BUILTIN_AGENT_SKILLS } from "../../../packages/adapters/src/tools/builtin-skills.prompt.ts";

const skills = BUILTIN_AGENT_SKILLS.map(({ name, description, content }) => ({
  name,
  description,
  content,
}));

if (skills.length === 0) throw new Error("BUILTIN_AGENT_SKILLS is empty");
const seen = new Set<string>();
for (const skill of skills) {
  for (const field of ["name", "description", "content"] as const) {
    if (typeof skill[field] !== "string" || skill[field].length === 0)
      throw new Error(`${skill.name}: ${field} is not a non-empty string`);
  }
  if (seen.has(skill.name)) throw new Error(`${skill.name}: duplicate built-in skill name`);
  seen.add(skill.name);
  if (!skill.content.startsWith(`---\nname: ${skill.name}\n`))
    throw new Error(`${skill.name}: content is not buildSkillMd output`);
}

process.stdout.write(`${JSON.stringify(skills, null, 2)}\n`);

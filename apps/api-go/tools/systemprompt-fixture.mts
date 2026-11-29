/**
 * Emits the base-system-prompt fixture the Go memory.systemPrompt serves and the guard
 * (`internal/procedures/memory/prompt_test.go`) proves current.
 *
 * The text comes from the shipped `renderBaseSystemPromptPreview`
 * (packages/adapters/src/runs/assembly/system-prompt.prompt.ts) itself — never a copy — for every
 * combination of Labs features the release can resolve. The feature list and the preview option
 * each feature drives are read from `LAB_FEATURES` (packages/contracts/src/labs.ts); a lab added
 * without extending the preview or this mapping is a generator error, and the fixture's
 * `features` header makes the Go guard fail until its list (and preview axes) follow.
 *
 * The preview clamps `codeFirst` to code mode, so a resolved set with `codeFirst` but not `code`
 * renders the same text as without it; the generator emits the effective combinations only and
 * Go normalizes the same way.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/systemprompt-fixture.mts \
 *     > apps/api-go/internal/procedures/memory/testdata/system-prompt.json
 */
import { LAB_FEATURES, type LabFeature } from "../../../packages/contracts/src/labs.ts";
import { renderBaseSystemPromptPreview } from "../../../packages/adapters/src/runs/assembly/system-prompt.prompt.ts";

type PreviewOption =
  | "ticketBoardEnabled"
  | "codeModeEnabled"
  | "codeFirst"
  | "docModeEnabled"
  | "dataModeEnabled";

// Each Labs feature's preview input. A feature the renderer does not name yet has no entry, and
// the check below refuses to write a fixture that would silently ignore it.
const OPTION_BY_FEATURE: Partial<Record<LabFeature, PreviewOption>> = {
  board: "ticketBoardEnabled",
  code: "codeModeEnabled",
  codeFirst: "codeFirst",
  doc: "docModeEnabled",
  data: "dataModeEnabled",
};

for (const feature of LAB_FEATURES) {
  if (!OPTION_BY_FEATURE[feature]) {
    throw new Error(
      `system prompt preview has no option for the new Lab "${feature}": ` +
        "extend renderBaseSystemPromptPreview and OPTION_BY_FEATURE, then regenerate",
    );
  }
}

const features = [...LAB_FEATURES];
const previews: Array<{ enabled: string[]; text: string }> = [];
for (let mask = 0; mask < 1 << features.length; mask += 1) {
  const enabled = features.filter((_, index) => (mask & (1 << index)) !== 0);
  // renderBaseSystemPromptPreview clamps codeFirst to code mode; the effective sets are the ones
  // the procedure can actually render.
  if (enabled.includes("codeFirst") && !enabled.includes("code")) continue;
  const options: Partial<Record<PreviewOption, boolean>> = {};
  for (const feature of features) options[OPTION_BY_FEATURE[feature]!] = enabled.includes(feature);
  previews.push({ enabled, text: renderBaseSystemPromptPreview(options) });
}

process.stdout.write(
  `${JSON.stringify(
    { source: "apps/api-go/tools/systemprompt-fixture.mts", features, previews },
    null,
    1,
  )}\n`,
);

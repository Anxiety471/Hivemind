/**
 * Emits the base-system-prompt fixture the Go memory.systemPrompt serves and the guard
 * (`internal/procedures/memory/systemprompt_fixture_test.go`) proves current.
 *
 * The text comes from the shipped `renderBaseSystemPromptPreview`
 * (packages/adapters/src/runs/assembly/system-prompt.prompt.ts:560) itself — never a copy — for
 * every combination of the three Labs flags the procedure derives. The preview is pure over those
 * booleans, so eight entries cover every answer the procedure can give.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/systemprompt-fixture.mts \
 *     > apps/api-go/internal/procedures/memory/testdata/system-prompt.json
 */
import { renderBaseSystemPromptPreview } from "../../../packages/adapters/src/runs/assembly/system-prompt.prompt.ts";

const previews = [];
for (const ticketBoardEnabled of [false, true]) {
  for (const codeModeEnabled of [false, true]) {
    for (const codeFirst of [false, true]) {
      previews.push({
        ticketBoardEnabled,
        codeModeEnabled,
        codeFirst,
        text: renderBaseSystemPromptPreview({
          ticketBoardEnabled,
          codeModeEnabled,
          codeFirst: codeModeEnabled && codeFirst,
        }),
      });
    }
  }
}

process.stdout.write(
  `${JSON.stringify({ source: "apps/api-go/tools/systemprompt-fixture.mts", previews }, null, 1)}\n`,
);

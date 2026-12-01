/**
 * Emits the MIME types the Drive keeps out of every file list and version history
 * (internal/drive/testdata/hidden-mime.json): `hidden` is HIDDEN_ARTIFACT_MIME_TYPES
 * (packages/db/src/artifacts/artifact-versions.ts:10, an MCP app's HTML card plus the kept step
 * screenshots) built from the same two contract constants, and `stepScreenshots` is
 * STEP_SCREENSHOT_MIME_TYPES alone. internal/drive/service.go and writes.go must list exactly these,
 * in this order (hidden_mime_test.go):
 *   node_modules/.bin/tsx apps/api-go/tools/drive-hidden-mime-fixture.mts \
 *     > apps/api-go/internal/drive/testdata/hidden-mime.json
 */
import { MCP_APP_MIME_TYPE } from "../../../packages/contracts/src/integrations/mcp-app.ts";
import { STEP_SCREENSHOT_MIME_TYPES } from "../../../packages/contracts/src/threads/attachments.ts";

process.stdout.write(
  `${JSON.stringify({ hidden: [MCP_APP_MIME_TYPE, ...STEP_SCREENSHOT_MIME_TYPES], stepScreenshots: STEP_SCREENSHOT_MIME_TYPES }, null, 2)}\n`,
);

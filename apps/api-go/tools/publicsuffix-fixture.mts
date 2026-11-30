/**
 * Emits the public-suffix trie the Go port (`internal/publicsuffix`) embeds: the flat arrays tldts
 * ships (nodeFlags, edgeStart, edgeLength, edgeChild, labelText, rulesRoot, exceptionsRoot) plus
 * its version, so a tldts bump fails the staleness test visibly.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/publicsuffix-fixture.mts \
 *     > apps/api-go/internal/publicsuffix/testdata/psl-trie.json
 */
import { loadTrie } from "./publicsuffix-trie.mts";

process.stdout.write(`${JSON.stringify(loadTrie())}\n`);

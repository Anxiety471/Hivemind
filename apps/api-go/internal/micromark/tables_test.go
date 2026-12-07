package micromark

import (
	"bytes"
	"go/format"
	"os"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const (
	tablesPath = "tables_gen.go"
	tablesTool = "apps/api-go/tools/mdvisible-tables.mts"
)

// TestTablesAreCurrent regenerates tables_gen.go from the installed Node and character-entities
// and requires it to equal the committed file: the named character references, JavaScript's
// per-unit toUpperCase and the Unicode punctuation/whitespace bitmaps all come from the runtime
// that serves production, so a Node, ICU or package upgrade that moves any of them must fail here
// rather than change a quoted preview silently. Under CI=true a missing tsx fails instead of
// skipping (tsoracle.Generate).
//
// The generator writes unaligned map keys; the committed file is gofmt'd, so both sides are
// formatted before the comparison.
func TestTablesAreCurrent(t *testing.T) {
	generated, err := format.Source(tsoracle.Generate(t, tablesTool))
	if err != nil {
		t.Fatalf("the generated tables do not format: %v", err)
	}
	committed, err := os.ReadFile(tablesPath)
	if err != nil {
		t.Fatal(err)
	}
	want, err := format.Source(committed)
	if err != nil {
		t.Fatalf("%s does not format: %v", tablesPath, err)
	}
	if !bytes.Equal(generated, want) {
		t.Fatalf("%s is stale: regenerate with\n  node_modules/.bin/tsx %s | gofmt > apps/api-go/internal/micromark/%s",
			tablesPath, tablesTool, tablesPath)
	}
}

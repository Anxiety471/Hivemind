package drive

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const hiddenMIMETool = "apps/api-go/tools/drive-hidden-mime-fixture.mts"

// TestHiddenMIMETypesFixtureIsCurrent regenerates the fixture from the TypeScript constants and
// requires the committed bytes to match.
func TestHiddenMIMETypesFixtureIsCurrent(t *testing.T) {
	out := tsoracle.Generate(t, hiddenMIMETool)
	want, err := os.ReadFile("testdata/hidden-mime.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Fatalf("testdata/hidden-mime.json is stale: regenerate it with\n  node_modules/.bin/tsx %s > apps/api-go/internal/drive/testdata/hidden-mime.json", hiddenMIMETool)
	}
}

// TestHiddenMIMETypesMatchTypeScript pins the Go lists to HIDDEN_ARTIFACT_MIME_TYPES and
// STEP_SCREENSHOT_MIME_TYPES: a type TypeScript starts hiding must be hidden here too, or an
// upload would join its family.
func TestHiddenMIMETypesMatchTypeScript(t *testing.T) {
	body, err := os.ReadFile("testdata/hidden-mime.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Hidden          []string `json:"hidden"`
		StepScreenshots []string `json:"stepScreenshots"`
	}
	if err := json.Unmarshal(body, &fixture); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(hiddenDriveMIMETypes, fixture.Hidden) {
		t.Errorf("hiddenDriveMIMETypes = %v, TypeScript HIDDEN_ARTIFACT_MIME_TYPES = %v", hiddenDriveMIMETypes, fixture.Hidden)
	}
	if !reflect.DeepEqual(stepScreenshotMIMETypes, fixture.StepScreenshots) {
		t.Errorf("stepScreenshotMIMETypes = %v, TypeScript STEP_SCREENSHOT_MIME_TYPES = %v", stepScreenshotMIMETypes, fixture.StepScreenshots)
	}
}

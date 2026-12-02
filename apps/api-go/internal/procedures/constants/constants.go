// Package constants ports the procedures whose TypeScript handler ignores the request: two
// lists the adapters own (`capabilities.sourcePresets`, `memory.providers`) and eight handlers
// that unconditionally throw FORBIDDEN because app accounts have no server authority
// (`deployment.get|update`, `integrationSetup.save`, `security.events`, `updater.status|check|
// apply`, `computer.releaseInterrupted`; routes/account.ts:285-317, routes/computer.ts:322,
// routes/onboarding.ts:89).
//
// None of them reads the environment or the database, so the answer is the same for every
// deployment. The two lists are TypeScript-originated and are never hand copied: they come from
// testdata/constants.json, written by packages/adapters/src/contracts/constants-fixture.ts (the shipped
// MCP_SOURCE_PRESETS and memoryProviderDescriptors() through the router's output schemas) and
// pinned by TestConstantsFixtureIsCurrent. A refused input is the contract's own zod issue list,
// proven against the real schemas by testdata/constants-cases.json.
package constants

import (
	_ "embed"
	"encoding/json"
	"fmt"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

//go:embed testdata/constants.json
var fixtureJSON []byte

type fixture struct {
	SecurityEventTypes []string        `json:"securityEventTypes"`
	SourcePresets      json.RawMessage `json:"sourcePresets"`
	MemoryProviders    json.RawMessage `json:"memoryProviders"`
}

var data = func() fixture {
	var loaded fixture
	if err := json.Unmarshal(fixtureJSON, &loaded); err != nil {
		panic(fmt.Sprintf("constants fixture is unreadable: %v", err))
	}
	if len(loaded.SecurityEventTypes) == 0 || len(loaded.SourcePresets) == 0 || len(loaded.MemoryProviders) == 0 {
		panic("constants fixture is missing a list: regenerate it with packages/adapters/src/contracts/constants-fixture.ts")
	}
	return loaded
}()

// forbidden is ORPCError("FORBIDDEN"): oRPC's default message for the code.
var forbidden = orpc.Forbidden("Forbidden")

// SourcePresets implements capabilities.sourcePresets.
func SourcePresets() (any, *orpc.Error) { return data.SourcePresets, nil }

// MemoryProviders implements memory.providers.
func MemoryProviders() (any, *orpc.Error) { return data.MemoryProviders, nil }

// Forbidden answers a procedure whose handler only throws FORBIDDEN, after its input schema
// (nil for a procedure that takes none) has accepted the request.
func Forbidden(parse func(orpc.Input) []validate.Issue, input orpc.Input) (any, *orpc.Error) {
	if parse != nil {
		if issues := parse(input); issues != nil {
			return nil, validate.Fail(issues)
		}
	}
	return nil, forbidden
}

// absent reports whether an optional key was left out.
func absent(value any) bool { return value == validate.Undefined }

// DeploymentUpdate is z.object({ signupsEnabled: boolean.optional(), signupAllowlist:
// string[].optional(), computerHost: enum("docker","this-mac").nullable().optional() }).
func DeploymentUpdate(input orpc.Input) []validate.Issue {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return issues
	}
	var found []validate.Issue
	if value := object.Field("signupsEnabled"); !absent(value) {
		_, problems := validate.Boolean(validate.Path{"signupsEnabled"}, value)
		found = append(found, problems...)
	}
	if value := object.Field("signupAllowlist"); !absent(value) {
		path := validate.Path{"signupAllowlist"}
		items, problems := validate.AsArray(path, value)
		found = append(found, problems...)
		for index, item := range items {
			_, problems := validate.String(path.With(index), item, validate.StringRules{})
			found = append(found, problems...)
		}
	}
	if value := object.Field("computerHost"); !absent(value) && value != nil {
		_, problems := validate.Enum(validate.Path{"computerHost"}, value, "docker", "this-mac")
		found = append(found, problems...)
	}
	return found
}

// UpdaterRequest is ServerUpdateRequestSchema: z.object({ repoUrl: string.max(400).optional(),
// branch: string.max(200).optional() }).
func UpdaterRequest(input orpc.Input) []validate.Issue {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return issues
	}
	var found []validate.Issue
	for _, field := range []struct {
		key string
		max int
	}{{"repoUrl", 400}, {"branch", 200}} {
		if value := object.Field(field.key); !absent(value) {
			_, problems := validate.String(validate.Path{field.key}, value, validate.StringRules{Max: field.max})
			found = append(found, problems...)
		}
	}
	return found
}

// IntegrationProviderConfig is z.object({ provider: string.min(1).max(64) })
// .catchall(string.trim().max(16384)): every other key is a credential string of its own.
func IntegrationProviderConfig(input orpc.Input) []validate.Issue {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return issues
	}
	_, found := validate.String(validate.Path{"provider"}, object.Field("provider"), validate.StringRules{Min: 1, Max: 64})
	for _, key := range object.Keys {
		// zod's catchall never visits an own `__proto__` key (JSON.parse makes one), whatever it holds.
		if key == "provider" || key == "__proto__" {
			continue
		}
		_, problems := validate.String(validate.Path{key}, object.Values[key], validate.StringRules{Trim: true, Max: 16384})
		found = append(found, problems...)
	}
	return found
}

// ReleaseInterrupted is z.object({ id: Id, workersStopped: z.literal(true) }).
func ReleaseInterrupted(input orpc.Input) []validate.Issue {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return issues
	}
	_, found := validate.String(validate.Path{"id"}, object.Field("id"), validate.StringRules{Min: 1})
	if value := object.Field("workersStopped"); value != true {
		found = append(found, validate.Issue{
			"code": "invalid_value", "values": []any{true}, "path": validate.Path{"workersStopped"}.Raw(),
			"message": "Invalid input: expected true",
		})
	}
	return found
}

// SecurityEvents is SecurityEventListInputSchema: an optional event type, three bounded
// optional strings and a page size that defaults to 100.
func SecurityEvents(input orpc.Input) []validate.Issue {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return issues
	}
	var found []validate.Issue
	if value := object.Field("type"); !absent(value) {
		_, problems := validate.Enum(validate.Path{"type"}, value, data.SecurityEventTypes...)
		found = append(found, problems...)
	}
	for _, field := range []struct {
		key string
		max int
	}{{"ip", 64}, {"userId", 128}, {"cursor", 128}} {
		if value := object.Field(field.key); !absent(value) {
			_, problems := validate.String(validate.Path{field.key}, value, validate.StringRules{Max: field.max})
			found = append(found, problems...)
		}
	}
	if value := object.Field("limit"); !absent(value) {
		_, problems := validate.Integer(validate.Path{"limit"}, value,
			validate.NumberRules{Min: validate.Float(1), Max: validate.Float(500)})
		found = append(found, problems...)
	}
	return found
}

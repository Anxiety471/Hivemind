package modelcredentials

import "testing"

// The decision catalog is valid for the approval role only, as TypeScript's modelSupportsRole
// says: a chat role refuses a decision model with the same "Unknown model" answer a
// model the catalog does not list gets.
func TestApprovalRoleAcceptsDecisionModels(t *testing.T) {
	for _, choice := range []struct{ provider, modelID string }{
		{"typesafe", "jev-1.14.0"},
		{"openrouter", "typesafe/jev-1.14"},
	} {
		if !DecisionModel(choice.provider, choice.modelID) {
			t.Fatalf("%s/%s is not in the decision catalog", choice.provider, choice.modelID)
		}
		problem, decision := decisionChoiceProblem("approval", choice.provider, choice.modelID)
		if !decision || problem != "" {
			t.Fatalf("approval role refused %s/%s: decision=%v problem=%q",
				choice.provider, choice.modelID, decision, problem)
		}
	}
}

func TestChatRolesRefuseDecisionModels(t *testing.T) {
	for _, role := range []string{"main", "light", "computer"} {
		for _, choice := range []struct{ provider, modelID string }{
			{"typesafe", "jev-1.14.0"},
			{"openrouter", "typesafe/jev-1.14"},
		} {
			problem, decision := decisionChoiceProblem(role, choice.provider, choice.modelID)
			if !decision || problem != UnknownProviderModel {
				t.Fatalf("%s role accepted %s/%s: decision=%v problem=%q",
					role, choice.provider, choice.modelID, decision, problem)
			}
		}
	}
}

// A chat model keeps its own rule: the decision check does not claim it.
func TestChatModelsAreNotDecisionModels(t *testing.T) {
	if problem, decision := decisionChoiceProblem("main", "anthropic", "claude-haiku-5-5"); decision || problem != "" {
		t.Fatalf("chat model claimed by the decision rule: decision=%v problem=%q", decision, problem)
	}
	if DecisionModel("typesafe", "typesafe/jev-1.14") || DecisionModel("openrouter", "jev-1.14.0") {
		t.Fatal("a decision model matched under the wrong provider")
	}
}

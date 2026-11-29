package tickets

import (
	"encoding/json"
	"slices"
)

// TicketAttentionTriage is TicketAttentionTriageSchema (packages/contracts/src/artifacts/board.ts):
// the Needs-you verdict the triage stored on a ticket.
type TicketAttentionTriage struct {
	Verdict         string             `json:"verdict"`
	Category        string             `json:"category"`
	Probabilities   map[string]float64 `json:"probabilities"`
	Model           string             `json:"model"`
	RubricVersion   string             `json:"rubricVersion"`
	TicketUpdatedAt string             `json:"ticketUpdatedAt"`
	TriagedAt       string             `json:"triagedAt"`
	SteerCount      *int               `json:"steerCount,omitempty"`
	SteeredAt       *string            `json:"steeredAt,omitempty"`
}

var attentionVerdicts = []string{"needs_person", "bot_can_proceed"}
var attentionCategories = []string{
	"bot_can_do", "credential", "payment", "irreversible", "preference", "physical", "unsure", "returned",
}

// readStoredAttentionTriage is the DTO's read of tickets.attentionTriage. A shape this release does
// not know reads as not triaged, as the TypeScript read does.
func readStoredAttentionTriage(raw []byte) *TicketAttentionTriage {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var value TicketAttentionTriage
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil
	}
	if !slices.Contains(attentionVerdicts, value.Verdict) ||
		!slices.Contains(attentionCategories, value.Category) {
		return nil
	}
	for _, probability := range value.Probabilities {
		if probability < 0 || probability > 1 {
			return nil
		}
	}
	return &value
}

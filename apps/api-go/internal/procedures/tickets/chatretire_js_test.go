package tickets

import "testing"

// retireWaitingQuestionsForTicket compares `ticketRef.trim().toLowerCase()` on both sides
// (ticket-chat-answers.ts:122,150).
func TestSingleTicketQuestionComparesLikeJavaScript(t *testing.T) {
	ask := func(ref string) map[string]any { return map[string]any{"ticketRef": ref} }
	if !isSingleTicketQuestion(ask("\ufeffTK-1\u00a0"), "tk-1") {
		t.Error("a padded reference did not match")
	}
	if isSingleTicketQuestion(ask("\u0130-1"), "i-1") {
		t.Error("U+0130 matched i")
	}
	if isSingleTicketQuestion(ask("tk-1\u0085"), "tk-1") {
		t.Error("U+0085 was trimmed")
	}
}

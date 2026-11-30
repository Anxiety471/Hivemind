package shared

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
)

// NormalizeEmail is normalizeEmail (packages/db/src/organization-members.ts): trim, then
// String.prototype.toLowerCase.
func NormalizeEmail(email string) string {
	return jstext.Lower(jstext.Trim(email))
}

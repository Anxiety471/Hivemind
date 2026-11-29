// Package labs is LAB_FEATURES and the functions over it (packages/contracts/src/labs.ts):
// which finished features this release knows, which an account stored, and which its deployment
// turns on for everyone. The account `me` answer and the memory prompt preview both read Labs,
// so the list lives here once instead of in each procedure.
//
// Features is pinned against TypeScript by tools/systemprompt-fixture.mts, which writes
// LAB_FEATURES into the preview fixture and enumerates every combination from it; a lab added on
// the TypeScript side changes the fixture, and the memory package's staleness test fails until
// this list (and the preview axes) follow.
package labs

// Features is LAB_FEATURES, in the contract's order.
var Features = []string{"board", "code", "codeFirst", "doc", "data"}

// Has is hasLab: whether the stored list names the feature.
func Has(stored []string, feature string) bool {
	for _, value := range stored {
		if value == feature {
			return true
		}
	}
	return false
}

// Resolve is resolveLabs (labs.ts:18-24): this release's features that the account stored or the
// deployment turns on for everyone, in the contract's order.
func Resolve(stored, deployment []string) []string {
	resolved := []string{}
	for _, feature := range Features {
		if Has(stored, feature) || Has(deployment, feature) {
			resolved = append(resolved, feature)
		}
	}
	return resolved
}

// Available is labsAvailable: LAB_FEATURES the deployment does not turn on for everyone.
func Available(deployment []string) []string {
	available := []string{}
	for _, feature := range Features {
		if !Has(deployment, feature) {
			available = append(available, feature)
		}
	}
	return available
}

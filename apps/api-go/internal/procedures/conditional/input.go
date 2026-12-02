package conditional

import (
	"encoding/json"
	"strconv"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// tokenPatternSource is the pattern of a Live Activity push token, printed verbatim in the
// invalid_format issue (zod 4 prints `/<source>/<flags>`); hexToken is the check itself.
const tokenPatternSource = `/^[a-fA-F0-9]{64,512}$/`

// hexToken is JS /^[a-fA-F0-9]{64,512}$/: `$` does not accept a trailing newline.
func hexToken(text string) bool {
	if len(text) < 64 || len(text) > 512 {
		return false
	}
	for index := range len(text) {
		character := text[index]
		switch {
		case character >= '0' && character <= '9',
			character >= 'a' && character <= 'f',
			character >= 'A' && character <= 'F':
		default:
			return false
		}
	}
	return true
}

// absent reports whether an optional key was left out.
func absent(value any) bool { return value == validate.Undefined }

// object reads a z.object() input; with optional set, no body at all is fine too (`.optional()`
// around the object), and the returned object is nil.
func object(input orpc.Input, optional bool) (*validate.Object, []validate.Issue) {
	if optional && len(input.Raw) == 0 {
		return nil, nil
	}
	return validate.Decode(input.Raw, nil)
}

// field is object.Field for an object that may be absent altogether.
func field(object *validate.Object, key string) any {
	if object == nil {
		return validate.Undefined
	}
	return object.Field(key)
}

// optionalEnum is z.enum([...]).optional(): a key left out is fine, anything else must be a member.
func optionalEnum(value any, key string, values []string) []validate.Issue {
	if absent(value) {
		return nil
	}
	_, issues := validate.Enum(validate.Path{key}, value, values...)
	return issues
}

// optionalClient is BillingClientSchema, z.literal("mobile").optional().
func optionalClient(value any) []validate.Issue {
	if absent(value) || value == "mobile" {
		return nil
	}
	return []validate.Issue{{
		"code": "invalid_value", "values": []any{"mobile"}, "path": validate.Path{"client"}.Raw(),
		"message": `Invalid input: expected "mobile"`,
	}}
}

// jsNumber is a decoded JSON number as JavaScript reads it; a literal that overflows (1e400) is
// Infinity, which no amount literal equals.
func jsNumber(value any) (float64, bool) {
	switch typed := value.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(string(typed), 64)
		return parsed, err == nil
	case float64:
		return typed, true
	}
	return 0, false
}

// creditAmount is ModelCreditAmountSchema, a union of number literals. Every branch's refusal is
// reported under one invalid_union, with its path relative to the union.
func creditAmount(key string, value any) []validate.Issue {
	if number, ok := jsNumber(value); ok {
		for _, amount := range data.CreditAmounts {
			if number == float64(amount) {
				return nil
			}
		}
	}
	branches := make([]any, len(data.CreditAmounts))
	for index, amount := range data.CreditAmounts {
		branches[index] = []any{validate.Issue{
			"code": "invalid_value", "values": []any{amount}, "path": []any{},
			"message": "Invalid input: expected " + strconv.Itoa(amount),
		}}
	}
	return []validate.Issue{{
		"code": "invalid_union", "errors": branches, "path": validate.Path{key}.Raw(), "message": "Invalid input",
	}}
}

// tokenIssues is `z.string().regex(/^[a-fA-F0-9]{64,512}$/)` on the key `token`.
func tokenIssues(value any) []validate.Issue {
	path := validate.Path{"token"}
	text, issues := validate.String(path, value, validate.StringRules{})
	if issues != nil {
		return issues
	}
	if hexToken(text) {
		return nil
	}
	return []validate.Issue{{
		"origin": "string", "code": "invalid_format", "format": "regex", "pattern": tokenPatternSource,
		"path": path.Raw(), "message": "Invalid string: must match pattern " + tokenPatternSource,
	}}
}

// AnalyticsScreenInput is AnalyticsScreenInput: z.object({ screen, surface, planLayout:
// PlanLayoutSchema.optional() }).strict().
func AnalyticsScreenInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	var found []validate.Issue
	_, problems := validate.Enum(validate.Path{"screen"}, decoded.Field("screen"), data.Screens...)
	found = append(found, problems...)
	_, problems = validate.Enum(validate.Path{"surface"}, decoded.Field("surface"), data.Surfaces...)
	found = append(found, problems...)
	found = append(found, optionalEnum(decoded.Field("planLayout"), "planLayout", data.PlanLayouts)...)
	return append(found, decoded.Unrecognized(nil, "screen", "surface", "planLayout")...)
}

// BillingStatusInput is z.object({ referralCode: z.string().min(1).max(64).optional() }).optional().
func BillingStatusInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, true)
	if issues != nil {
		return issues
	}
	if value := field(decoded, "referralCode"); !absent(value) {
		_, found := validate.String(validate.Path{"referralCode"}, value, validate.StringRules{Min: 1, Max: 64})
		return found
	}
	return nil
}

// BillingCheckoutInput is z.object({ client, interval: ByokIntervalSchema.optional(), tier:
// ByokTierSchema.optional() }).optional().
func BillingCheckoutInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, true)
	if issues != nil {
		return issues
	}
	found := optionalClient(field(decoded, "client"))
	found = append(found, optionalEnum(field(decoded, "interval"), "interval", data.Intervals)...)
	return append(found, optionalEnum(field(decoded, "tier"), "tier", data.Tiers)...)
}

// BillingPortalInput is z.object({ client: BillingClientSchema }).optional().
func BillingPortalInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, true)
	if issues != nil {
		return issues
	}
	return optionalClient(field(decoded, "client"))
}

// SelectFundingInput is z.object({ funding: enum("byok","credits"), client, interval, tier }).
func SelectFundingInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	_, found := validate.Enum(validate.Path{"funding"}, decoded.Field("funding"), "byok", "credits")
	found = append(found, optionalClient(decoded.Field("client"))...)
	found = append(found, optionalEnum(decoded.Field("interval"), "interval", data.Intervals)...)
	return append(found, optionalEnum(decoded.Field("tier"), "tier", data.Tiers)...)
}

// PurchaseCreditsInput is z.object({ amountCents: ModelCreditAmountSchema, monthly: z.boolean(),
// client: BillingClientSchema }).
func PurchaseCreditsInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	found := creditAmount("amountCents", decoded.Field("amountCents"))
	_, problems := validate.Boolean(validate.Path{"monthly"}, decoded.Field("monthly"))
	found = append(found, problems...)
	return append(found, optionalClient(decoded.Field("client"))...)
}

// SetMonthlyCreditsInput is z.object({ amountCents: ModelCreditAmountSchema }).
func SetMonthlyCreditsInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	return creditAmount("amountCents", decoded.Field("amountCents"))
}

// ChangeTierInput is z.object({ tier: ByokTierSchema }).
func ChangeTierInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	_, found := validate.Enum(validate.Path{"tier"}, decoded.Field("tier"), data.Tiers...)
	return found
}

// ClaimReferralInput is z.object({ code: z.string().min(1).max(64) }).
func ClaimReferralInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	_, found := validate.String(validate.Path{"code"}, decoded.Field("code"), validate.StringRules{Min: 1, Max: 64})
	return found
}

// SetSizeInput is z.object({ computerId: Id, size: ComputerSizeSchema }).
func SetSizeInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	_, found := validate.String(validate.Path{"computerId"}, decoded.Field("computerId"), validate.StringRules{Min: 1})
	_, problems := validate.Enum(validate.Path{"size"}, decoded.Field("size"), data.ComputerSizes...)
	return append(found, problems...)
}

// FollowWorkActivityInput is z.object({ token: z.string().regex(/^[a-fA-F0-9]{64,512}$/).optional() }).
func FollowWorkActivityInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	if value := decoded.Field("token"); !absent(value) {
		return tokenIssues(value)
	}
	return nil
}

// RegisterWorkActivityStartsInput is z.object({ token: z.string().regex(/^[a-fA-F0-9]{64,512}$/) }).
func RegisterWorkActivityStartsInput(input orpc.Input) []validate.Issue {
	decoded, issues := object(input, false)
	if issues != nil {
		return issues
	}
	return tokenIssues(decoded.Field("token"))
}

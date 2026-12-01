package tickets

import (
	"strings"
	"testing"
)

// The decision refinement is zod's superRefine: two issues with their own paths, in order, raised
// only when no earlier issue aborted the parse.
func TestDecisionRefinementSpeaksZod(t *testing.T) {
	for _, test := range []struct {
		name string
		body string
		want []string
	}{
		{"recommended mismatch", `{"title":"t","decision":{"question":"q","options":["a","b","c"],"recommended":"x"}}`,
			[]string{`"message":"Recommended option must match one of the 3 options.","path":["decision","recommended"]`}},
		{"duplicate options", `{"title":"t","decision":{"question":"q","options":["a","A","c"],"recommended":"a"}}`,
			[]string{`"message":"Decision options must be 3 distinct non-empty choices.","path":["decision","options"]`}},
		{"both, options first", `{"title":"t","decision":{"question":"q","options":["a","a","c"],"recommended":"x"}}`,
			[]string{`"path":["decision","options"]`, `"path":["decision","recommended"]`}},
		{"empty recommended still refined", `{"title":"t","decision":{"question":"q","options":["a","b","c"],"recommended":""}}`,
			[]string{`"code":"too_small"`, `"message":"Recommended option must match one of the 3 options."`}},
		{"trimmed and lowered before comparing", `{"title":"t","decision":{"question":" q ","options":[" a ","b","c"],"recommended":"A"}}`,
			nil},
	} {
		_, failure := parseCreate(input(test.body))
		if test.want == nil {
			if failure != nil {
				t.Errorf("%s: unexpected failure %s", test.name, pullRequestIssues(t, failure))
			}
			continue
		}
		issues := pullRequestIssues(t, failure)
		previous := -1
		for _, want := range test.want {
			index := strings.Index(issues, want)
			if index < 0 {
				t.Errorf("%s: issues %s lack %s", test.name, issues, want)
				break
			}
			if index < previous {
				t.Errorf("%s: issues out of order: %s", test.name, issues)
				break
			}
			previous = index
		}
		if len(test.want) == 1 && strings.Count(issues, `"code"`) != 1 {
			t.Errorf("%s: expected one issue, got %s", test.name, issues)
		}
	}
}

// A length check still runs on a value that is not an array, and an array past its cap reports the
// cap alone (its items are never parsed), which also stops the object's own refine.
func TestArraySizeChecksMatchZod(t *testing.T) {
	for _, test := range []struct {
		name string
		body string
		want []string
	}{
		{"workers as a long string", `{"title":"t","workerBotIds":"` + strings.Repeat("x", 21) + `"}`,
			[]string{`"code":"invalid_type","expected":"array"`, `"message":"Too big: expected string to have <=20 characters"`, `"origin":"string"`}},
		{"workers as a length object", `{"title":"t","workerBotIds":{"length":21}}`,
			[]string{`"code":"invalid_type","expected":"array"`, `"message":"Too big: expected unknown to be <=20"`, `"origin":"unknown"`}},
		{"pull requests as a string", `{"title":"t","pullRequests":"` + strings.Repeat("x", 11) + `"}`,
			[]string{`"code":"invalid_type","expected":"array"`, `"message":"Too big: expected string to have <=10 characters"`}},
		{"options past the cap hide item issues", `{"title":"t","decision":{"question":"q","options":["a","b","c",1],"recommended":"a"}}`,
			[]string{`"code":"too_big"`, `"message":"Too big: expected array to have exactly 3 items"`}},
		{"options short list keeps item issues first", `{"title":"t","decision":{"question":"q","options":["a",1],"recommended":"a"}}`,
			[]string{`"code":"invalid_type","expected":"string"`, `"message":"Too small: expected array to have exactly 3 items"`}},
	} {
		_, failure := parseCreate(input(test.body))
		issues := pullRequestIssues(t, failure)
		previous := -1
		for _, want := range test.want {
			index := strings.Index(issues, want)
			if index < 0 {
				t.Errorf("%s: issues %s lack %s", test.name, issues, want)
				break
			}
			if index < previous {
				t.Errorf("%s: issues out of order: %s", test.name, issues)
				break
			}
			previous = index
		}
	}
}

// The object's refine reads the parsed owners, so it runs beside a failed length check and not
// beside an aborted field, and it is skipped when an owner itself failed.
func TestOwnerRefineRunsUnlessAborted(t *testing.T) {
	for _, test := range []struct {
		name string
		body string
		want bool
	}{
		{"beside an empty title", `{"title":"","ownerUserId":"p","ownerBotId":"p"}`, true},
		{"beside an empty board", `{"title":"t","boardId":"","ownerUserId":"p","ownerBotId":"p"}`, true},
		{"not beside a wrong type", `{"title":"t","workerBotIds":"x","ownerUserId":"p","ownerBotId":"p"}`, false},
		{"not beside an array cap", `{"title":"t","pullRequests":[` + strings.Repeat(`{"url":"https://a.com/o/r/pull/1"},`, 10) + `{"url":"https://a.com/o/r/pull/1"}],"ownerUserId":"p","ownerBotId":"p"}`, false},
		{"not when an owner failed", `{"title":"t","ownerUserId":"","ownerBotId":"p"}`, false},
		// A link or repository the normalizer refuses is a transform issue, which aborts the refine;
		// the decision's superRefine issue is a check and does not.
		{"not beside a refused repository", `{"title":"t","ownerUserId":"p","ownerBotId":"p","repository":"bad"}`, false},
		{"not beside a refused pull request", `{"title":"t","ownerUserId":"p","ownerBotId":"p","pullRequests":[{"url":"bad"}]}`, false},
		{"not beside a refused issue", `{"title":"t","ownerUserId":"p","ownerBotId":"p","issues":[{"url":"bad"}]}`, false},
		{"not beside a refused link and a decision", `{"title":"t","ownerUserId":"p","ownerBotId":"p","repository":"bad","decision":{"question":"q","options":["a","a","c"],"recommended":"x"}}`, false},
		{"beside a bad decision", `{"title":"t","ownerUserId":"p","ownerBotId":"p","decision":{"question":"q","options":["a","a","c"],"recommended":"x"}}`, true},
	} {
		_, failure := parseCreate(input(test.body))
		issues := pullRequestIssues(t, failure)
		if got := strings.Contains(issues, `"Specify at most one of ownerUserId or ownerBotId"`); got != test.want {
			t.Errorf("%s: ownerBotId refine = %v, want %v: %s", test.name, got, test.want, issues)
		}
	}
}

// .length(n) compares with ===, so an object whose length member is not a number is never n, however
// it reads as one; .max(n) compares with <= and coerces.
func TestExactLengthDoesNotCoerce(t *testing.T) {
	for _, test := range []struct {
		name  string
		field string
		small bool
	}{
		{"a number", `3`, false},
		{"a string of it", `"3"`, true},
		{"a padded string", `" 3 "`, true},
		{"a hex string", `"0x3"`, true},
		{"true", `true`, true},
		{"null", `null`, true},
		{"a float of it", `3.0`, false},
	} {
		body := `{"title":"t","decision":{"question":"q","options":{"length":` + test.field + `},"recommended":"a"}}`
		_, failure := parseCreate(input(body))
		issues := pullRequestIssues(t, failure)
		if got := strings.Contains(issues, `"Too small: expected unknown to be exactly 3`) ||
			strings.Contains(issues, `"Too small: expected unknown to be >=3`); got != test.small {
			t.Errorf("%s: size issue = %v, want %v: %s", test.name, got, test.small, issues)
		}
	}
}

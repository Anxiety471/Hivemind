package local

import "testing"

// RequestMaxBytes is rpcRequestMaxBytes (apps/api/src/http/request-body-limit.ts:65):
// max(16 MiB, ceil(max/3)*4 + 1 MiB).
func TestRequestMaxBytesRoundsTheBase64ExpansionUp(t *testing.T) {
	const mib = 1024 * 1024
	for _, c := range []struct{ upload, want int64 }{
		{0, 16 * mib},
		{10 * mib, 16 * mib},   // 15029592 is under the floor
		{12 * mib, 17825792},   // 4194304*4 + 1 MiB
		{50_000_000, 67715244}, // ceil(16666666.67) = 16666667; *4 + 1 MiB
		{50_000_001, 67715244}, // 16666667 exactly
		{50_000_002, 67715248}, // 16666667.33 rounds up to 16666668
	} {
		if got := RequestMaxBytes(c.upload); got != c.want {
			t.Errorf("RequestMaxBytes(%d) = %d, want %d", c.upload, got, c.want)
		}
	}
}

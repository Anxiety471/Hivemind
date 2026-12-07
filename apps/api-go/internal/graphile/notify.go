package graphile

import "encoding/json"

// insertCount is the `count` of a jobs:insert payload: how many jobs a producer
// added. A missing or unreadable payload means one (main.js handleNotification).
func insertCount(payload string) int {
	var body struct {
		Count *int `json:"count"`
	}
	if json.Unmarshal([]byte(payload), &body) != nil || body.Count == nil {
		return 1
	}
	return max(*body.Count, 0)
}

// breaking is whether a worker:migrate payload announces a breaking migration.
func breaking(payload string) bool {
	var body struct {
		Breaking bool `json:"breaking"`
	}
	return json.Unmarshal([]byte(payload), &body) == nil && body.Breaking
}

package bootstrap

import (
	"encoding/json"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

func TestParseInput(t *testing.T) {
	for body, want := range map[string]Input{
		`{}`:                                {},
		`{"botId":"b"}`:                     {BotID: "b"},
		`{"groupId":"g"}`:                   {GroupID: "g"},
		`{"botId":"b","groupId":"g","x":1}`: {BotID: "b", GroupID: "g"},
		`{"botId":"\ud83d\ude00"}`:          {BotID: "😀"},
	} {
		got, failure := ParseInput(orpc.Input{Raw: json.RawMessage(body)})
		if failure != nil || got != want {
			t.Errorf("ParseInput(%s) = %+v, %v; want %+v", body, got, failure, want)
		}
	}
	for _, body := range []string{
		``, `null`, `[]`, `"x"`, `5`,
		`{"botId":""}`, `{"botId":5}`, `{"botId":null}`, `{"groupId":""}`, `{"groupId":[]}`,
		`{"botId":"b","groupId":""}`,
	} {
		if _, failure := ParseInput(orpc.Input{Raw: json.RawMessage(body)}); failure == nil || failure.Code != "BAD_REQUEST" {
			t.Errorf("ParseInput(%s) = %v, want BAD_REQUEST", body, failure)
		}
	}
}

package local

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/auth"
)

func buildServer() *Server {
	return New(nil, auth.New(nil, auth.Config{}), []Procedure{{Name: "availability.items", ReadOnly: true}},
		Config{BuildID: "20261117113741", Minimums: map[string]string{"web": "20261201000000"}, WebOrigin: "https://app.example.test"})
}

func post(s *Server, clientBuild string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPost, "/rpc/availability/items", nil)
	if clientBuild != "" {
		request.Header.Set("x-rakazo-client-build", clientBuild)
	}
	recorder := httptest.NewRecorder()
	s.ServeHTTP(recorder, request, "availability.items")
	return recorder
}

// The id an answer names is the one in force when it is served, on the ordinary path and on the
// 426 update-required path alike, and an empty id names none.
func TestAnswersNameTheCurrentBuildID(t *testing.T) {
	s := buildServer()
	for _, path := range []struct{ name, client string }{{"served", ""}, {"update required", "web/20260101000000"}} {
		for _, build := range []string{"20261117113741", "20261205101112", ""} {
			s.SetBuildID(build)
			recorder := post(s, path.client)
			if path.client != "" && recorder.Code != 426 {
				t.Fatalf("%s: status %d, want 426", path.name, recorder.Code)
			}
			got, present := recorder.Header()["X-Rakazo-Build"]
			if build == "" && present {
				t.Errorf("%s: an empty id still sent %v", path.name, got)
			}
			if build != "" && (len(got) != 1 || got[0] != build) {
				t.Errorf("%s: header %v, want %s", path.name, got, build)
			}
		}
	}
}

func TestSetBuildIDIsSafeWhileServing(t *testing.T) {
	s := buildServer()
	var group sync.WaitGroup
	for i := 0; i < 4; i++ {
		group.Add(2)
		go func() {
			defer group.Done()
			for j := 0; j < 100; j++ {
				for _, client := range []string{"", "web/20260101000000"} {
					if got := post(s, client).Header().Get("X-Rakazo-Build"); got != "20261117113741" && got != "20261205101112" {
						t.Errorf("header %q is neither id", got)
					}
				}
			}
		}()
		go func(i int) {
			defer group.Done()
			for j := 0; j < 100; j++ {
				s.SetBuildID([]string{"20261117113741", "20261205101112"}[(i+j)%2])
			}
		}(i)
	}
	group.Wait()
}

// Config.BuildID is the id the server starts with; SetBuildID replaces it.
func TestNewStartsWithTheConfiguredBuildID(t *testing.T) {
	s := buildServer()
	if got := s.BuildID(); got != "20261117113741" {
		t.Fatalf("BuildID = %q, want the configured id", got)
	}
	if got := post(s, "").Header().Get("X-Rakazo-Build"); got != "20261117113741" {
		t.Fatalf("header = %q before any SetBuildID", got)
	}
	empty := New(nil, auth.New(nil, auth.Config{}), nil, Config{})
	if got := empty.BuildID(); got != "" {
		t.Fatalf("BuildID = %q with none configured", got)
	}
}

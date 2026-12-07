package main

import (
	"strings"
	"testing"
)

func TestParseTasksRefusesAnEmptyOrUnknownList(t *testing.T) {
	implemented := []string{"run.forget-secrets"}
	for _, raw := range []string{"", " , ", "run.continue", "run.forget-secrets,call.expire"} {
		if tasks, err := parseTasks(raw, implemented); err == nil {
			t.Errorf("parseTasks(%q) = %v, want an error", raw, tasks)
		}
	}
	tasks, err := parseTasks(" run.forget-secrets , run.forget-secrets", implemented)
	if err != nil || len(tasks) != 1 || tasks[0] != "run.forget-secrets" {
		t.Fatalf("parseTasks = %v, %v; repeats collapse", tasks, err)
	}
}

func TestPoolIDsAreRecognisableAndUnique(t *testing.T) {
	first, err := newPoolID()
	if err != nil {
		t.Fatal(err)
	}
	second, _ := newPoolID()
	if !strings.HasPrefix(first, poolPrefix) || first == second {
		t.Fatalf("pool ids %q and %q", first, second)
	}
}

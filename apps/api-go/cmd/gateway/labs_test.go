package main

import (
	"reflect"
	"testing"
)

func TestDeploymentLabs(t *testing.T) {
	cases := []struct {
		name                              string
		board, code, codeFirst, doc, data bool
		want                              []string
	}{
		{"none", false, false, false, false, false, []string{}},
		{"board", true, false, false, false, false, []string{"board"}},
		{"code mode and code first", false, true, true, false, false, []string{"code", "codeFirst"}},
		{"document and data modes", false, false, false, true, true, []string{"doc", "data"}},
		{"all in the order of the contract", true, true, true, true, true, []string{"board", "code", "codeFirst", "doc", "data"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := deploymentLabs(c.board, c.code, c.codeFirst, c.doc, c.data); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("deploymentLabs = %v, want %v", got, c.want)
			}
		})
	}
}

package spaces

import (
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/bots"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/botsections"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/externalconversations"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/groups"
)

var navigationActor = db.Actor{UserID: "u", SpaceID: "s1"}

func validBot(id, space string) bots.Bot {
	return bots.Bot{
		ID: id, SpaceID: space, ThreadID: "t-" + id, AvatarSet: "organic", ReplyMode: "chat", ComputerMode: "team",
	}
}

func validSpaceBot(id, space string) bots.SpaceBot {
	return bots.SpaceBot{ID: id, SpaceID: space, AvatarSet: "organic"}
}

func validGroup(id, space string) groups.Group {
	return groups.Group{
		ID: id, SpaceID: space, ThreadID: "t-" + id,
		Members: []groups.GroupMember{{BotID: "b1", AvatarSet: "organic"}, {BotID: "b2", AvatarSet: "rakazo"}},
	}
}

func validSpaceGroup(id, space string) groups.SpaceGroup {
	return groups.SpaceGroup{
		ID: id, SpaceID: space,
		Members: []groups.GroupMember{{BotID: "b1", AvatarSet: "organic"}},
	}
}

func validConversation(id, space string) externalconversations.Conversation {
	return externalconversations.Conversation{
		ID: id, SpaceID: space, BotID: "b1", ThreadID: "t-" + id,
		AutomatedSenders: []externalconversations.AutomatedSender{{ID: "sender", Name: "Ada"}},
	}
}

// validNavigation is a navigation every list of which parses: the current Space and a second one,
// each with a bot, a group, an external chat and a section.
func validNavigation() Navigation {
	section := func(id string) botsections.Section { return botsections.Section{ID: id, Name: "n", Position: 0} }
	return Navigation{
		Current: CurrentSpace{
			ID:                    "s1",
			Name:                  "One",
			Bots:                  []bots.Bot{validBot("b1", "s1")},
			Groups:                []groups.Group{validGroup("g1", "s1")},
			ExternalConversations: []externalconversations.Conversation{validConversation("e1", "s1")},
			BotSections:           []botsections.Section{section("sec1")},
		},
		Spaces: []SpaceEntry{
			{
				ID: "s1", Name: "One", BotCount: 1,
				Bots:                  []bots.SpaceBot{validSpaceBot("b1", "s1")},
				Groups:                []groups.SpaceGroup{validSpaceGroup("g1", "s1")},
				ExternalConversations: []externalconversations.Conversation{validConversation("e1", "s1")},
				BotSections:           []botsections.Section{section("sec1")},
			},
			{
				ID: "s2", Name: "Two", BotCount: 2,
				Bots:                  []bots.SpaceBot{validSpaceBot("b3", "s2")},
				Groups:                []groups.SpaceGroup{validSpaceGroup("g2", "s2")},
				ExternalConversations: []externalconversations.Conversation{validConversation("e2", "s2")},
				BotSections:           []botsections.Section{section("sec2")},
			},
		},
	}
}

func TestValidateNavigationAcceptsAParseableAnswer(t *testing.T) {
	if failure := validateNavigation(validNavigation(), navigationActor); failure != nil {
		t.Fatalf("valid navigation = %v", failure)
	}
	// A Space with nothing in it is a valid entry.
	empty := validNavigation()
	empty.Spaces = append(empty.Spaces, SpaceEntry{
		ID: "s3", Bots: []bots.SpaceBot{}, Groups: []groups.SpaceGroup{},
		ExternalConversations: []externalconversations.Conversation{}, BotSections: []botsections.Section{},
	})
	if failure := validateNavigation(empty, navigationActor); failure != nil {
		t.Fatalf("empty entry = %v", failure)
	}
}

// Every stored value SpaceNavigationSchema refuses, in each place the schema looks: the current
// Space, and the entry of the current Space or of another one.
func TestValidateNavigationRefusesWhatTheSchemaRefuses(t *testing.T) {
	empty := ""
	long := strings.Repeat("x", 201)
	mutations := map[string]func(*Navigation){
		"current id empty":               func(n *Navigation) { n.Current.ID = "" },
		"current id is not the Space":    func(n *Navigation) { n.Current.ID = "s2" },
		"current bot id":                 func(n *Navigation) { n.Current.Bots[0].ID = "" },
		"current bot thread":             func(n *Navigation) { n.Current.Bots[0].ThreadID = "" },
		"current bot section":            func(n *Navigation) { n.Current.Bots[0].SectionID = &empty },
		"current bot parent":             func(n *Navigation) { n.Current.Bots[0].ParentBotID = &empty },
		"current bot avatar":             func(n *Navigation) { n.Current.Bots[0].AvatarSet = "future" },
		"current bot reply mode":         func(n *Navigation) { n.Current.Bots[0].ReplyMode = "shout" },
		"current group id":               func(n *Navigation) { n.Current.Groups[0].ID = "" },
		"current group thread":           func(n *Navigation) { n.Current.Groups[0].ThreadID = "" },
		"current group section":          func(n *Navigation) { n.Current.Groups[0].SectionID = &empty },
		"current group member":           func(n *Navigation) { n.Current.Groups[0].Members[0].BotID = "" },
		"current group member avatar":    func(n *Navigation) { n.Current.Groups[0].Members[1].AvatarSet = "x" },
		"current external id":            func(n *Navigation) { n.Current.ExternalConversations[0].ID = "" },
		"current external bot":           func(n *Navigation) { n.Current.ExternalConversations[0].BotID = "" },
		"current external thread":        func(n *Navigation) { n.Current.ExternalConversations[0].ThreadID = "" },
		"current external sender id":     func(n *Navigation) { n.Current.ExternalConversations[0].AutomatedSenders[0].ID = "" },
		"current external sender long":   func(n *Navigation) { n.Current.ExternalConversations[0].AutomatedSenders[0].ID = long },
		"current external sender name":   func(n *Navigation) { n.Current.ExternalConversations[0].AutomatedSenders[0].Name = "" },
		"current section id":             func(n *Navigation) { n.Current.BotSections[0].ID = "" },
		"current section position":       func(n *Navigation) { n.Current.BotSections[0].Position = -1 },
		"entry id":                       func(n *Navigation) { n.Spaces[1].ID = "" },
		"entry bot count":                func(n *Navigation) { n.Spaces[1].BotCount = -1 },
		"entry bot id":                   func(n *Navigation) { n.Spaces[1].Bots[0].ID = "" },
		"entry bot space":                func(n *Navigation) { n.Spaces[1].Bots[0].SpaceID = "" },
		"entry bot section":              func(n *Navigation) { n.Spaces[1].Bots[0].SectionID = &empty },
		"entry bot parent":               func(n *Navigation) { n.Spaces[1].Bots[0].ParentBotID = &empty },
		"entry bot run error":            func(n *Navigation) { n.Spaces[1].Bots[0].RunErrorID = &empty },
		"entry bot avatar":               func(n *Navigation) { n.Spaces[1].Bots[0].AvatarSet = "future" },
		"entry group id":                 func(n *Navigation) { n.Spaces[1].Groups[0].ID = "" },
		"entry group space":              func(n *Navigation) { n.Spaces[1].Groups[0].SpaceID = "" },
		"entry group section":            func(n *Navigation) { n.Spaces[1].Groups[0].SectionID = &empty },
		"entry group member":             func(n *Navigation) { n.Spaces[1].Groups[0].Members[0].BotID = "" },
		"entry group member avatar":      func(n *Navigation) { n.Spaces[1].Groups[0].Members[0].AvatarSet = "x" },
		"entry external id":              func(n *Navigation) { n.Spaces[1].ExternalConversations[0].ID = "" },
		"entry external thread":          func(n *Navigation) { n.Spaces[1].ExternalConversations[0].ThreadID = "" },
		"entry external sender":          func(n *Navigation) { n.Spaces[1].ExternalConversations[0].AutomatedSenders[0].Name = long },
		"entry section id":               func(n *Navigation) { n.Spaces[1].BotSections[0].ID = "" },
		"entry section position":         func(n *Navigation) { n.Spaces[1].BotSections[0].Position = -2 },
		"current entry bot id":           func(n *Navigation) { n.Spaces[0].Bots[0].ID = "" },
		"current entry group id":         func(n *Navigation) { n.Spaces[0].Groups[0].ID = "" },
		"current entry external id":      func(n *Navigation) { n.Spaces[0].ExternalConversations[0].ID = "" },
		"current entry section id":       func(n *Navigation) { n.Spaces[0].BotSections[0].ID = "" },
		"current entry section position": func(n *Navigation) { n.Spaces[0].BotSections[0].Position = -1 },
	}
	for name, mutate := range mutations {
		navigation := validNavigation()
		mutate(&navigation)
		failure := validateNavigation(navigation, navigationActor)
		if failure == nil || failure.Code != "INTERNAL_SERVER_ERROR" || failure.Message != "Output validation failed" {
			t.Errorf("%s: validateNavigation = %+v, want the router's output failure", name, failure)
		}
	}
}

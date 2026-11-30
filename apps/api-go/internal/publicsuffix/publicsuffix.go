// Package publicsuffix is a byte-exact port of the TypeScript site helpers in
// packages/core/src/primitives/egress.ts: hostSite, urlSite and the tldts 7.4.19
// `parse(host, {allowPrivateDomains: true, validateHostname: false})` they call.
//
// A site is the registrable domain of a host (private-section suffixes such as github.io count),
// or the host itself for an IP literal, a bracketed host, or a host with no registrable domain.
//
// JavaScript strings are UTF-16, and tldts compares, slices and measures them in code units, so
// the port runs on []uint16 and converts at the boundary. A Go string is read as UTF-8 with lone
// surrogates carried as WTF-8 (the gateway boundary's encoding) and written back the same way.
//
// The public-suffix trie is data generated from the installed tldts by
// tools/publicsuffix-fixture.mts into testdata/psl-trie.json, which a test pins byte for byte.
// Never edit it by hand.
package publicsuffix

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
	"sync"
	"unicode/utf16"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/whatwgurl"
)

//go:embed testdata/psl-trie.json
var trieJSON []byte

// HostSite is hostSite(hostname): ok is false where TypeScript returns undefined (an empty host
// after trim, lowercase and removal of one trailing dot).
func HostSite(hostname string) (string, bool) {
	host := normalizedHost(jstext.Units(whatwgurl.TrimJS(hostname)))
	if len(host) == 0 {
		return "", false
	}
	if site, ok := siteOf(host); ok {
		return jstext.String(site), true
	}
	return jstext.String(host), true
}

// URLSite is urlSite(input): new URL(input.trim()), http: or https: only, then
// HostSite(url.hostname). ok is false where TypeScript returns undefined.
func URLSite(input string) (string, bool) {
	u, err := whatwgurl.Parse(whatwgurl.TrimJS(input))
	if err != nil {
		return "", false
	}
	if p := u.Protocol(); p != "http:" && p != "https:" {
		return "", false
	}
	return HostSite(u.Hostname())
}

// normalizedHost is the part of egress.ts normalizedHost after trim:
// toLowerCase().replace(/\.$/, "").
func normalizedHost(trimmed []uint16) []uint16 {
	lowered := jstext.LowerUnits(trimmed)
	if n := len(lowered); n > 0 && lowered[n-1] == '.' {
		lowered = lowered[:n-1]
	}
	return lowered
}

// siteOf is egress.ts siteOf(host, true). ok is false for undefined.
func siteOf(host []uint16) ([]uint16, bool) {
	isIP, domain, hasDomain := parse(host)
	if isIP || (len(host) > 0 && host[0] == '[') {
		return host, true
	}
	return domain, hasDomain
}

// parse is tldts parseImpl with FLAG.ALL, allowPrivateDomains true, validateHostname false and the
// other options at their defaults (mixedInputs, detectIp, extractHostname true, no validHosts, no
// special-use detection). It returns what siteOf reads: isIp and domain (hasDomain false for a
// null domain, which includes a null extracted hostname).
func parse(url []uint16) (isIP bool, domain []uint16, hasDomain bool) {
	hostname, ok := extractHostname(url, isValidHostname(url))
	if !ok {
		return false, nil, false
	}
	if isIp(hostname) {
		return true, nil, false
	}
	domain, hasDomain = getDomain(suffixLookup(hostname), hostname)
	return false, domain, hasDomain
}

// ---- tldts-core: extract-hostname ----

// at is charCodeAt with NaN (out of range) as -1. Every use compares for equality or a lower
// bound that the JavaScript guards, so -1 never turns a NaN false into a true.
func at(s []uint16, i int) int {
	if i < 0 || i >= len(s) {
		return -1
	}
	return int(s[i])
}

func startsWith(s []uint16, prefix string) bool {
	if len(s) < len(prefix) {
		return false
	}
	for i := range len(prefix) {
		if s[i] != uint16(prefix[i]) {
			return false
		}
	}
	return true
}

// indexOfColonSlash is url.indexOf(':/', from).
func indexOfColonSlash(s []uint16, from int) int {
	for i := from; i+1 < len(s); i++ {
		if s[i] == ':' && s[i+1] == '/' {
			return i
		}
	}
	return -1
}

// sliceJS is s.slice(from, to) for non-negative from and to.
func sliceJS(s []uint16, from, to int) []uint16 {
	if to > len(s) {
		to = len(s)
	}
	if from >= to {
		return nil
	}
	return s[from:to]
}

// stripControl is url.replace(/[\t\n\r]/g, ”).
func stripControl(s []uint16) []uint16 {
	out := make([]uint16, 0, len(s))
	for _, c := range s {
		if c != 9 && c != 10 && c != 13 {
			out = append(out, c)
		}
	}
	return out
}

// specialScheme is getSpecialScheme: 0 not special, 1 special, 2 file. The comparison is
// `charCode | 32` against a lower-case letter, so some non-letters alias, as in JavaScript.
func specialScheme(s []uint16, schemeStart, colonIndex int) int {
	length := colonIndex - schemeStart
	lower := func(i int) int { return at(s, schemeStart+i) | 32 }
	c0 := lower(0)
	switch length {
	case 2:
		if c0 == 'w' && lower(1) == 's' {
			return 1
		}
	case 3:
		c1, c2 := lower(1), lower(2)
		if (c0 == 'w' && c1 == 's' && c2 == 's') || (c0 == 'f' && c1 == 't' && c2 == 'p') {
			return 1
		}
	case 4:
		c1, c2, c3 := lower(1), lower(2), lower(3)
		if c0 == 'h' && c1 == 't' && c2 == 't' && c3 == 'p' {
			return 1
		}
		if c0 == 'f' && c1 == 'i' && c2 == 'l' && c3 == 'e' {
			return 2
		}
	case 5:
		if c0 == 'h' && lower(1) == 't' && lower(2) == 't' && lower(3) == 'p' && lower(4) == 's' {
			return 1
		}
	}
	return 0
}

func isHostEnd(code int) bool { return code == 47 || code == 92 || code == 63 || code == 35 }

// extractHostname is tldts-core extractHostname(url, urlIsValidHostname, validate=false). ok is
// false for null. The inline validation the JavaScript fuses in when `validate` is set is dead
// code with validateHostname:false and is not ported.
func extractHostname(url []uint16, urlIsValid bool) ([]uint16, bool) {
	start := 0
	end := len(url)
	hasUpper := false
	isSpecial := false

	if !urlIsValid {
		if startsWith(url, "data:") {
			return nil, false
		}
		for start < len(url) && url[start] <= 32 {
			start++
		}
		for end > start+1 && url[end-1] <= 32 {
			end--
		}
		if at(url, start) == '/' && at(url, start+1) == '/' {
			start += 2
		} else if indexOfProtocol := indexOfColonSlash(url, start); indexOfProtocol != -1 {
			switch special := specialScheme(url, start, indexOfProtocol); special {
			case 1:
				isSpecial = true
				start = indexOfProtocol + 2
				for at(url, start) == '/' || at(url, start) == '\\' {
					start++
				}
			case 2:
				isSpecial = true
				start = indexOfProtocol + 1
				slashes := 0
				for (at(url, start) == '/' || at(url, start) == '\\') && slashes < 2 {
					start++
					slashes++
				}
				if slashes < 2 {
					return nil, false
				}
			default:
				for i := start; i < indexOfProtocol; i++ {
					code := int(url[i]) | 32
					if !((code >= 'a' && code <= 'z') || (code >= '0' && code <= '9') ||
						code == '.' || code == '-' || code == '+') {
						if raw := url[i]; raw == 9 || raw == 10 || raw == 13 {
							return extractHostname(stripControl(url), urlIsValid)
						}
						return nil, false
					}
				}
				if at(url, indexOfProtocol+2) == '/' {
					start = indexOfProtocol + 3
				} else {
					return nil, false
				}
			}
		} else if at(url, start) != '[' {
			indexOfColon := -1
			for i := start; i < end; i++ {
				code := int(url[i])
				if code == 9 || code == 10 || code == 13 {
					return extractHostname(stripControl(url), urlIsValid)
				}
				if code == ':' {
					indexOfColon = i
					break
				}
				if isHostEnd(code) {
					break
				}
			}
			if indexOfColon != -1 {
				hasIdentifier := false
				for i := indexOfColon + 1; i < end; i++ {
					code := int(url[i])
					if isHostEnd(code) {
						break
					}
					if code == '@' {
						hasIdentifier = true
						break
					}
				}
				if !hasIdentifier {
					allDigits := true
					i := indexOfColon + 1
					for ; i < end; i++ {
						code := int(url[i])
						if isHostEnd(code) {
							break
						}
						if code < '0' || code > '9' {
							allDigits = false
							break
						}
					}
					if i == indexOfColon+1 {
						allDigits = false
					}
					if !allDigits {
						special := specialScheme(url, start, indexOfColon)
						if special == 0 {
							isBareIPv6 := false
							for j := indexOfColon + 1; j < end; j++ {
								code := int(url[j])
								if isHostEnd(code) {
									break
								}
								if code == ':' {
									isBareIPv6 = true
									break
								}
							}
							if !isBareIPv6 {
								return nil, false
							}
						} else {
							isSpecial = true
							start = indexOfColon + 1
							if special == 2 {
								slashes := 0
								for (at(url, start) == '/' || at(url, start) == '\\') && slashes < 2 {
									start++
									slashes++
								}
								if slashes < 2 {
									return nil, false
								}
							} else {
								for at(url, start) == '/' || at(url, start) == '\\' {
									start++
								}
							}
						}
					}
				}
			}
		}

		indexOfIdentifier := -1
		indexOfClosingBracket := -1
		indexOfPort := -1
		indexOfFirstColon := -1
		hasControl := false
		for i := start; i < end; i++ {
			code := int(url[i])
			if code < 64 {
				if code == 47 || code == 35 || code == 63 {
					end = i
					break
				} else if code == ':' {
					if indexOfFirstColon == -1 {
						indexOfFirstColon = i
					}
					indexOfPort = i
				} else if code == 9 || code == 10 || code == 13 {
					hasControl = true
				}
			} else if isSpecial && code == '\\' {
				end = i
				break
			} else if code == '@' {
				indexOfIdentifier = i
				indexOfFirstColon = -1
			} else if code == ']' {
				indexOfClosingBracket = i
			} else if code >= 'A' && code <= 'Z' {
				hasUpper = true
			}
		}
		if hasControl {
			return extractHostname(stripControl(url), urlIsValid)
		}
		if indexOfIdentifier != -1 && indexOfIdentifier >= start && indexOfIdentifier < end {
			start = indexOfIdentifier + 1
		}
		if at(url, start) == '[' {
			if indexOfClosingBracket != -1 {
				return jstext.LowerUnits(sliceJS(url, start+1, indexOfClosingBracket)), true
			}
			return nil, false
		} else if indexOfPort != -1 && indexOfPort > start && indexOfPort < end &&
			indexOfFirstColon == indexOfPort {
			end = indexOfPort
		}
		if start >= end {
			return nil, false
		}
	}

	for end > start+1 && at(url, end-1) == '.' {
		end--
	}
	hostname := url[start:end]
	if hasUpper {
		return jstext.LowerUnits(hostname), true
	}
	return hostname, true
}

// ---- tldts-core: is-valid ----

func isValidASCII(code int) bool {
	return (code >= 'a' && code <= 'z') || (code >= '0' && code <= '9') || code > 127
}

// isValidHostname is tldts-core's default export of is-valid.
func isValidHostname(hostname []uint16) bool {
	if len(hostname) > 255 || len(hostname) == 0 {
		return false
	}
	if first := int(hostname[0]); !isValidASCII(first) && first != '.' && first != '_' {
		return false
	}
	lastDotIndex := -1
	lastCharCode := -1
	for i, c := range hostname {
		code := int(c)
		if code == '.' {
			if i-lastDotIndex > 64 || lastCharCode == '.' || lastCharCode == '-' {
				return false
			}
			lastDotIndex = i
		} else if !(isValidASCII(code) || code == '-' || code == '_') ||
			(code == '-' && lastCharCode == '.') {
			return false
		}
		lastCharCode = code
	}
	return len(hostname)-lastDotIndex-1 <= 63 && lastCharCode != '-'
}

// ---- tldts-core: is-ip ----

func isProbablyIPv4(hostname []uint16) bool {
	if len(hostname) < 7 || len(hostname) > 15 {
		return false
	}
	dots := 0
	for _, c := range hostname {
		if c == '.' {
			dots++
		} else if c < '0' || c > '9' {
			return false
		}
	}
	return dots == 3 && hostname[0] != '.' && hostname[len(hostname)-1] != '.'
}

func isProbablyIPv6(hostname []uint16) bool {
	if len(hostname) < 3 {
		return false
	}
	start := 0
	if hostname[0] == '[' {
		start = 1
	}
	end := len(hostname)
	if hostname[end-1] == ']' {
		end--
	}
	if end-start > 39 {
		return false
	}
	hasColon := false
	for ; start < end; start++ {
		c := hostname[start]
		if c == ':' {
			hasColon = true
		} else if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return hasColon
}

func isIp(hostname []uint16) bool { return isProbablyIPv6(hostname) || isProbablyIPv4(hostname) }

// ---- tldts-core: domain ----

// getDomain is tldts-core getDomain with no validHosts.
func getDomain(suffix, hostname []uint16) ([]uint16, bool) {
	leadingDots := 0
	if len(hostname) > 0 && hostname[0] == '.' {
		for leadingDots < len(hostname) && hostname[leadingDots] == '.' {
			leadingDots++
		}
	}
	if len(suffix) == len(hostname)-leadingDots {
		return nil, false
	}
	// hostname.lastIndexOf('.', hostname.length - suffix.length - 2): a negative fromIndex is 0.
	from := len(hostname) - len(suffix) - 2
	if from < 0 {
		from = 0
	}
	if from >= len(hostname) {
		from = len(hostname) - 1
	}
	last := -1
	for i := from; i >= 0; i-- {
		if hostname[i] == '.' {
			last = i
			break
		}
	}
	if last == -1 {
		return hostname, true
	}
	return hostname[last+1:], true
}

// ---- tldts: suffix-trie ----

type trieFile struct {
	TLDTS          string   `json:"tldts"`
	NodeFlags      []uint16 `json:"nodeFlags"`
	EdgeStart      []int    `json:"edgeStart"`
	EdgeLength     []int    `json:"edgeLength"`
	EdgeChild      []int    `json:"edgeChild"`
	LabelText      string   `json:"labelText"`
	RulesRoot      int      `json:"rulesRoot"`
	ExceptionsRoot int      `json:"exceptionsRoot"`
}

type edge struct {
	off, n int
	child  int
}

// trie is tldts' flat trie with each node's edges ordered by label. The JavaScript binary-searches
// djb2 hashes and then confirms the label; labels are unique within a node (the generator
// asserts it), so a label search finds the same edge.
type trie struct {
	flags      []uint16
	edgeStart  []int
	edges      []edge
	wildcard   []int // per node: index of its '*' edge, or -1
	labels     []uint16
	rules      int
	exceptions int
}

var loadTrie = sync.OnceValue(func() *trie {
	var f trieFile
	if err := json.Unmarshal(trieJSON, &f); err != nil {
		panic(fmt.Sprintf("publicsuffix: psl-trie.json: %v", err))
	}
	t := &trie{
		flags:      f.NodeFlags,
		edgeStart:  f.EdgeStart,
		edges:      make([]edge, len(f.EdgeLength)),
		wildcard:   make([]int, len(f.NodeFlags)),
		labels:     utf16.Encode([]rune(f.LabelText)),
		rules:      f.RulesRoot,
		exceptions: f.ExceptionsRoot,
	}
	if len(f.EdgeStart) != len(f.NodeFlags)+1 || len(f.EdgeChild) != len(f.EdgeLength) {
		panic("publicsuffix: psl-trie.json arrays disagree in length")
	}
	offset := 0
	for e := range t.edges {
		t.edges[e] = edge{off: offset, n: f.EdgeLength[e], child: f.EdgeChild[e]}
		offset += f.EdgeLength[e]
	}
	if offset != len(t.labels) {
		panic("publicsuffix: psl-trie.json edge lengths do not tile labelText")
	}
	for node := range t.flags {
		own := t.edges[t.edgeStart[node]:t.edgeStart[node+1]]
		slices.SortFunc(own, func(a, b edge) int {
			return slices.Compare(t.labels[a.off:a.off+a.n], t.labels[b.off:b.off+b.n])
		})
		t.wildcard[node] = -1
		for i, e := range own {
			if i > 0 && slices.Equal(t.labels[own[i-1].off:own[i-1].off+own[i-1].n], t.labels[e.off:e.off+e.n]) {
				panic("publicsuffix: psl-trie.json repeats a label within a node")
			}
			if e.n == 1 && t.labels[e.off] == '*' {
				t.wildcard[node] = t.edgeStart[node] + i
			}
		}
	}
	return t
})

// find is findEdge: the child edge of node labelled label, or -1.
func (t *trie) find(node int, label []uint16) int {
	lo, hi := t.edgeStart[node], t.edgeStart[node+1]
	for lo < hi {
		mid := int(uint(lo+hi) >> 1)
		e := t.edges[mid]
		switch c := slices.Compare(t.labels[e.off:e.off+e.n], label); {
		case c < 0:
			lo = mid + 1
		case c > 0:
			hi = mid
		default:
			return mid
		}
	}
	return -1
}

// step is one label of walk: the specific edge, else the node's wildcard edge.
func (t *trie) step(node int, label []uint16) int {
	if e := t.find(node, label); e != -1 {
		return e
	}
	return t.wildcard[node]
}

// walk walks hostname's labels right to left from root and returns the deepest node whose flag
// passes mask, with the label's bounds (tldts walk()).
func (t *trie) walk(hostname []uint16, root int, mask uint16) (matchNode, matchStart, matchEnd int, ok bool) {
	node := root
	end := len(hostname)
	matchNode = -1
	for i := len(hostname) - 1; i >= 0; i-- {
		if hostname[i] != '.' {
			continue
		}
		start := i + 1
		e := t.step(node, hostname[start:end])
		if e == -1 {
			return matchNode, matchStart, matchEnd, matchNode != -1
		}
		node = t.edges[e].child
		if t.flags[node]&mask != 0 {
			matchNode, matchStart, matchEnd = node, start, end
		}
		end = i
	}
	if e := t.step(node, hostname[:end]); e != -1 {
		node = t.edges[e].child
		if t.flags[node]&mask != 0 {
			matchNode, matchStart, matchEnd = node, 0, end
		}
	}
	return matchNode, matchStart, matchEnd, matchNode != -1
}

// suffixLookup is the public suffix of hostname for allowPrivateDomains: true. The fast path of
// tldts-core is skipped for that option; exceptions are tried first, then rules, then the
// default `*` rule (the right-most label).
func suffixLookup(hostname []uint16) []uint16 {
	t := loadTrie()
	const mask = 1 | 2 // ICANN | PRIVATE
	if _, _, end, ok := t.walk(hostname, t.exceptions, mask); ok {
		return sliceJS(hostname, end+1, len(hostname))
	}
	if _, start, _, ok := t.walk(hostname, t.rules, mask); ok {
		return hostname[start:]
	}
	for i := len(hostname) - 1; i >= 0; i-- {
		if hostname[i] == '.' {
			return hostname[i+1:]
		}
	}
	return hostname
}

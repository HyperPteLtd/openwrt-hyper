package router

import (
	"errors"
	"github.com/HyperPteLtd/openwrt-hyper/internal/subscription"
	"maps"
	"regexp"
	"slices"
	"strings"
)

type NodeRef struct {
	Source string `json:"source"`
	ID     string `json:"node"`
}
type LocalGroup struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	Kind    string    `json:"kind,omitempty"`
	Members []NodeRef `json:"members"`
}

var localKinds = []string{"", "selector", "urltest", "fallback", "loadbalance"}

var localID = regexp.MustCompile("^local:[a-zA-Z0-9_-]{1,64}$")

func (p Policy) refs() []NodeRef {
	var r []NodeRef
	for _, g := range p.Groups {
		r = append(r, g.Members...)
	}
	return r
}
func (i Intent) ReferencesSource(source string) bool {
	if i.Source == source {
		return true
	}
	for _, r := range i.Policy.refs() {
		if r.Source == source {
			return true
		}
	}
	return false
}

type profileStore interface {
	Load(string) (subscription.Profile, error)
}

func LoadProfile(i Intent, s profileStore) (subscription.Profile, error) {
	p, e := s.Load(i.Source)
	if e != nil {
		return p, e
	}
	bySource := map[string]map[string]subscription.Node{}
	seen := map[string]bool{}
	for _, n := range p.Nodes {
		seen[n.ID] = true
	}
	primary := maps.Clone(seen)
	for _, r := range i.Policy.refs() {
		if r.Source == i.Source {
			if !primary[r.ID] {
				return p, errors.New("referenced primary node no longer exists")
			}
			continue
		}
		set, ok := bySource[r.Source]
		if !ok {
			other, e := s.Load(r.Source)
			if e != nil {
				return p, errors.New("referenced subscription unavailable")
			}
			set = map[string]subscription.Node{}
			for _, n := range other.Nodes {
				set[n.ID] = n
			}
			bySource[r.Source] = set
		}
		n, ok := set[r.ID]
		if !ok {
			return p, errors.New("referenced node no longer exists")
		}
		if !seen[n.ID] {
			p.Nodes = append(p.Nodes, n)
			seen[n.ID] = true
		}
	}
	return p, nil
}
func validateRefs(p Policy) error {
	if len(p.Groups) > 128 {
		return errors.New("too many local groups")
	}
	ids := map[string]bool{}
	for _, g := range p.Groups {
		if !localID.MatchString(g.ID) || ids[g.ID] || strings.TrimSpace(g.Name) == "" || len(g.Name) > 128 || len(g.Members) == 0 || len(g.Members) > 1024 || !slices.Contains(localKinds, g.Kind) {
			return errors.New("invalid local group")
		}
		ids[g.ID] = true
	}
	for _, r := range p.refs() {
		if len(r.Source) == 0 || len(r.Source) > 256 || !strings.HasPrefix(r.ID, "node:") {
			return errors.New("invalid explicit source/node reference")
		}
	}
	return nil
}

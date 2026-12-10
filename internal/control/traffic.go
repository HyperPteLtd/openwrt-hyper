package control

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"regexp"
	"slices"
	"strings"
	"time"
)

type Traffic struct {
	Available bool   `json:"available"`
	Down      uint64 `json:"down_bytes_per_second"`
	Up        uint64 `json:"up_bytes_per_second"`
	DownTotal uint64 `json:"down_bytes"`
	UpTotal   uint64 `json:"up_bytes"`
}
type Connection struct {
	ID          string   `json:"id"`
	Source      string   `json:"device,omitempty"`
	Destination string   `json:"destination,omitempty"`
	Network     string   `json:"network,omitempty"`
	Rule        string   `json:"rule,omitempty"`
	Outbound    string   `json:"outbound,omitempty"`
	Chain       []string `json:"chain,omitempty"`
	Created     int64    `json:"created_at,omitempty"`
	Closed      int64    `json:"closed_at,omitempty"`
	Result      string   `json:"result"`
	Upload      uint64   `json:"upload,omitempty"`
	Download    uint64   `json:"download,omitempty"`
}
type tracked struct {
	ID, Rule, RulePayload string
	Upload, Download      uint64
	Start                 time.Time
	Chains                []string
	Metadata              struct{ Network, Host, SourceIP, DestinationIP, DestinationPort string }
}

func join(host, port string) string {
	if host == "" || port == "" {
		return host
	}
	return net.JoinHostPort(host, port)
}
func (t tracked) connection() Connection {
	m := t.Metadata
	dest := m.Host
	if dest == "" {
		dest = m.DestinationIP
	}
	// The device is its address; the source port only tells one connection from the next.
	r := Connection{ID: t.ID, Source: m.SourceIP, Destination: join(dest, m.DestinationPort), Network: m.Network, Rule: t.Rule, Result: "routed", Chain: t.Chains, Upload: t.Upload, Download: t.Download}
	if t.RulePayload != "" {
		r.Rule += "," + t.RulePayload
	}
	for i, n := range r.Chain {
		r.Chain[i] = fromCore(n)
	}
	if len(r.Chain) > 0 {
		r.Outbound = r.Chain[0]
	}
	if !t.Start.IsZero() {
		r.Created = t.Start.UnixMilli()
	}
	if t.Upload > 0 || t.Download > 0 {
		r.Result = "traffic_observed"
	}
	return r
}

// dialFailure matches the core's report of a connection it could not open:
// [TCP] dial <outbound> [(match <rule>/<payload>)] <source>[(<process>)] --> <destination> error: <cause>
var dialFailure = regexp.MustCompile(`\[(TCP|UDP)\] dial (\S+) (?:\(match ([^/]+)/(.*?)\) )?(\S+?)(?:\(.*?\))? --> (\S+) error: `)

// FailedDial reads a core log line that reports a failed dial as a closed connection record.
// The cause stays out: it can carry node addresses and free-form server text.
func FailedDial(line string, now int64) (Connection, bool) {
	m := dialFailure.FindStringSubmatch(line)
	if m == nil {
		return Connection{}, false
	}
	source := m[5]
	if host, _, e := net.SplitHostPort(source); e == nil {
		source = host
	}
	out := fromCore(m[2])
	c := Connection{Source: source, Destination: m[6], Network: strings.ToLower(m[1]), Outbound: out, Chain: []string{out}, Created: now, Closed: now, Result: "failed"}
	if m[3] != "" {
		c.Rule = m[3] + "," + m[4]
	}
	return c, true
}

// Connections records each connection the core opens, changes or closes, and the traffic it has
// carried so far, comparing one snapshot with the next. wait sets the pace: a connection opened
// and closed between two snapshots is never seen.
func (c Client) Connections(ctx context.Context, wait func(context.Context) error, record func(Connection)) error {
	previous := map[string]Connection{}
	for {
		var snapshot struct{ Connections []tracked }
		if err := c.call(ctx, "GET", "/connections", nil, &snapshot); err != nil {
			return err
		}
		active := make(map[string]Connection, len(snapshot.Connections))
		for _, t := range snapshot.Connections {
			if t.ID == "" {
				continue
			}
			item := t.connection()
			active[item.ID] = item
			old, ok := previous[item.ID]
			switch {
			case !ok || old.Outbound != item.Outbound || !slices.Equal(old.Chain, item.Chain):
				record(item)
			case old.Result != item.Result || old.Upload != item.Upload || old.Download != item.Download:
				// Only the traffic moved: this updates a kept record and never brings back a dropped one.
				record(Connection{ID: item.ID, Result: item.Result, Upload: item.Upload, Download: item.Download})
			}
		}
		for id, item := range previous {
			if _, ok := active[id]; !ok {
				// As with the counters, a close ends a kept record and never brings back a dropped one.
				record(Connection{ID: id, Result: item.Result, Upload: item.Upload, Download: item.Download, Closed: time.Now().UnixMilli()})
			}
		}
		previous = active
		if err := wait(ctx); err != nil {
			return err
		}
	}
}

func (c Client) Traffic(ctx context.Context) (Traffic, error) {
	r, e := c.request(ctx, "GET", "/traffic", nil)
	if e != nil {
		return Traffic{}, e
	}
	defer r.Close()
	scanner := bufio.NewScanner(r)
	if !scanner.Scan() {
		if e = scanner.Err(); e == nil {
			e = errors.New("empty traffic sample")
		}
		return Traffic{}, e
	}
	var sample struct{ Up, Down, UpTotal, DownTotal uint64 }
	if e = json.Unmarshal(scanner.Bytes(), &sample); e != nil {
		return Traffic{}, e
	}
	return Traffic{Available: true, Up: sample.Up, Down: sample.Down, UpTotal: sample.UpTotal, DownTotal: sample.DownTotal}, nil
}

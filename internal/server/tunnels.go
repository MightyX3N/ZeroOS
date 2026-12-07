package server

import (
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/MightyX3N/zeroos/internal/apps"
)

// appTunnels makes and keeps the playit tunnels of apps reached through
// playit: one per port (or one for a port's TCP and UDP together).
type appTunnels struct {
	s     *Server
	mu    sync.Mutex
	asked time.Time
}

func (t *appTunnels) rows(appID string) []appTunnelRow {
	var out []appTunnelRow
	rows, err := t.s.C.DB.Query(`SELECT id,playit_id,local_port,proto,address FROM tunnels WHERE kind='app' AND app_id=?`, appID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	for rows.Next() {
		var r appTunnelRow
		if rows.Scan(&r.id, &r.pid, &r.local, &r.proto, &r.address) == nil {
			out = append(out, r)
		}
	}
	return out
}

type appTunnelRow struct {
	id      int64
	pid     string
	local   int
	proto   string
	address string
}

func (t *appTunnels) Ensure(a *apps.App, want []apps.TunnelWant) (map[string]string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.s.Playit.Linked() {
		return nil, errors.New("Link a playit account first, under Sharing online, so ZeroOS can make tunnels for " + a.Name + ".")
	}
	have := t.rows(a.ID)
	used := map[int64]bool{}
	out := map[string]string{}
	made := false
	for _, w := range want {
		found := false
		for _, r := range have {
			if !used[r.id] && r.local == w.Local && r.proto == w.Proto {
				used[r.id], found = true, true
				out[w.Key] = r.address
				break
			}
		}
		if found {
			continue
		}
		pid, err := t.s.Playit.CreateTunnel("ZeroOS - "+w.Name, w.Local, w.Proto)
		t.s.C.Log("system", "made a playit tunnel for", w.Name, a.ID, err == nil, errText(err))
		if err != nil {
			return nil, errors.New("playit couldn't make a tunnel for " + w.Name + ": " + err.Error())
		}
		_, _ = t.s.C.DB.Exec(`INSERT INTO tunnels(kind,app_id,name,local_port,proto,playit_id,created_by,created) VALUES('app',?,?,?,?,?,?,?)`, a.ID, w.Name, w.Local, w.Proto, pid, a.InstalledBy, time.Now().Unix())
		out[w.Key] = ""
		made = true
	}
	for _, r := range have {
		if !used[r.id] {
			_ = t.s.Playit.DeleteTunnel(r.pid)
			_, _ = t.s.C.DB.Exec(`DELETE FROM tunnels WHERE id=?`, r.id)
		}
	}
	if made {
		go t.s.chaseAddresses()
	}
	return out, nil
}

func (t *appTunnels) Addresses(appID string) map[string]string {
	a, err := t.s.Apps.Get(appID)
	if err != nil {
		return map[string]string{}
	}
	read := func() (map[string]string, bool) {
		out, missing := map[string]string{}, false
		rows := t.rows(appID)
		for key, local := range a.Settings.TunnelPorts {
			proto := key[strings.LastIndex(key, "/")+1:]
			for _, r := range rows {
				if r.local == local && r.proto == proto {
					out[key] = r.address
					missing = missing || r.address == ""
				}
			}
		}
		return out, missing
	}
	out, missing := read()
	t.mu.Lock()
	stale := time.Since(t.asked) > 3*time.Second
	if missing && stale {
		t.asked = time.Now()
	}
	t.mu.Unlock()
	if missing && stale {
		t.s.refreshTunnelAddresses()
		out, _ = read()
	}
	return out
}

func (t *appTunnels) Drop(appID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, r := range t.rows(appID) {
		_ = t.s.Playit.DeleteTunnel(r.pid)
		_, _ = t.s.C.DB.Exec(`DELETE FROM tunnels WHERE id=?`, r.id)
	}
}

package apps

import (
	"context"
	"encoding/json"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Usage is how much of the mini PC an app uses right now.
type Usage struct {
	CPU float64 `json:"cpu"` // percent of one core, summed over the app's containers
	Mem uint64  `json:"mem"` // bytes
}

var usageCache struct {
	sync.Mutex
	at      time.Time
	running bool
	data    map[string]Usage
}

// Usage returns the latest numbers at once and asks Docker for new ones in
// the background when they are older than a few seconds (docker stats takes
// about two seconds, which a page shouldn't wait for).
func (m *Manager) Usage() map[string]Usage {
	usageCache.Lock()
	defer usageCache.Unlock()
	if usageCache.data == nil && !usageCache.running { // the very first time: wait for the numbers
		usageCache.data = readUsage()
		usageCache.at = time.Now()
	}
	if time.Since(usageCache.at) > 5*time.Second && !usageCache.running {
		usageCache.running = true
		go func() {
			d := readUsage()
			usageCache.Lock()
			if d != nil {
				usageCache.data = d
			}
			usageCache.at = time.Now()
			usageCache.running = false
			usageCache.Unlock()
		}()
	}
	out := map[string]Usage{}
	for k, v := range usageCache.data {
		out[k] = v
	}
	return out
}

func readUsage() map[string]Usage {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	ids, err := exec.CommandContext(ctx, "docker", "ps", "--filter", "label=zeroos.app", "--format", `{{.ID}} {{.Label "zeroos.app"}}`).Output()
	if err != nil {
		return nil
	}
	appOf := map[string]string{}
	args := []string{"stats", "--no-stream", "--format", "{{json .}}"}
	for _, line := range strings.Split(strings.TrimSpace(string(ids)), "\n") {
		f := strings.Fields(line)
		if len(f) == 2 {
			appOf[f[0]] = f[1]
			args = append(args, f[0])
		}
	}
	out := map[string]Usage{}
	if len(appOf) == 0 {
		return out
	}
	raw, err := exec.CommandContext(ctx, "docker", args...).Output()
	if err != nil {
		return nil
	}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		var st struct{ ID, CPUPerc, MemUsage string }
		if json.Unmarshal([]byte(line), &st) != nil {
			continue
		}
		id := ""
		for full, app := range appOf {
			if strings.HasPrefix(full, st.ID) || strings.HasPrefix(st.ID, full) {
				id = app
			}
		}
		if id == "" {
			continue
		}
		u := out[id]
		u.CPU += parsePercent(st.CPUPerc)
		u.Mem += parseSize(strings.TrimSpace(strings.SplitN(st.MemUsage, "/", 2)[0]))
		out[id] = u
	}
	return out
}

func parsePercent(s string) float64 {
	v, _ := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(s), "%"), 64)
	return v
}

// parseSize reads Docker's sizes like "1.2GiB", "640MiB", "512kB".
func parseSize(s string) uint64 {
	units := []struct {
		suf string
		mul float64
	}{{"KiB", 1 << 10}, {"MiB", 1 << 20}, {"GiB", 1 << 30}, {"TiB", 1 << 40}, {"kB", 1e3}, {"KB", 1e3}, {"MB", 1e6}, {"GB", 1e9}, {"TB", 1e12}, {"B", 1}}
	for _, u := range units {
		if strings.HasSuffix(s, u.suf) {
			v, err := strconv.ParseFloat(strings.TrimSuffix(s, u.suf), 64)
			if err != nil {
				return 0
			}
			return uint64(v * u.mul)
		}
	}
	return 0
}

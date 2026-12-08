package apps

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"
)

// How an app is reached.
//
// Every app picks one of three ways when it is installed, before it starts:
//
//   - home:    only at home, on its own address on the home network
//   - playit:  from anywhere, through playit.gg tunnels made before the app starts
//   - forward: from anywhere, through ports the router forwards to the app
//
// Whichever it is, the app is told its address before it starts: in the
// settings of the compose file that name it, and as ZEROOS_ADDRESS and friends
// for compose files that ask for them.

const (
	NetHome    = "home"
	NetPlayit  = "playit"
	NetForward = "forward"
)

// NetOf is how the app is reached.
func (a *App) NetOf() string {
	switch a.Settings.Net {
	case NetPlayit, NetForward:
		return a.Settings.Net
	}
	return NetHome
}

// AppPort is one port an app publishes, as its compose file writes it.
type AppPort struct {
	Service   string `json:"service"`
	Container int    `json:"container"` // the port inside
	Host      int    `json:"host"`      // on this mini PC, as written (0: none, or Docker picks)
	Proto     string `json:"proto"`     // tcp or udp
	Page      bool   `json:"page"`      // the app's page
	Own       bool   `json:"own"`       // also on the app's own home address
	Off       bool   `json:"off"`       // left off this mini PC: another app has that port here
	Home      string `json:"home"`      // where devices at home reach it ("" when they can't)
	Outside   string `json:"outside"`   // where people outside reach it ("" when they can't, or not yet)
	HostNet   bool   `json:"hostNet"`   // its part runs on the mini PC's own network: the port is the mini PC's
	HomeOnly  bool   `json:"homeOnly"`  // only of use at home (for finding the app), so not suggested for outside
	Local     int    `json:"-"`         // where playit's agent reaches it on this computer
}

func (p AppPort) key() string { return fmt.Sprintf("%s/%d/%s", p.Service, p.Container, p.Proto) }

// ports lists the ports the app's compose file publishes. Port is where ZeroOS
// put a store app's page.
func (p *composePlan) ports(in buildInput) []AppPort {
	var out []AppPort
	hostPage := func(svc string, port int) {
		for _, x := range out {
			if x.Page {
				return
			}
		}
		if port > 0 {
			out = append(out, AppPort{Service: svc, Container: port, Host: port, Proto: "tcp", Page: true, HostNet: true})
		}
	}
	add := func(svc string, host, target int, proto string, page bool) {
		if proto != "udp" {
			proto = "tcp"
		}
		for _, x := range out {
			if x.Service == svc && x.Container == target && x.Proto == proto && x.Host == host {
				return
			}
		}
		out = append(out, AppPort{Service: svc, Container: target, Host: host, Proto: proto, Page: page})
	}
	if p.yamlDoc != nil {
		services, _ := p.yamlDoc["services"].(map[string]any)
		names := make([]string, 0, len(services))
		for n := range services {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			sm, _ := services[n].(map[string]any)
			if nm, _ := sm["network_mode"].(string); nm != "" {
				// on the mini PC's own network (or another part's): ports aren't
				// published, the part listens on the mini PC's address itself
				if nm == "host" {
					x, _ := sm["x-runtipi"].(map[string]any)
					if main, _ := x["is_main"].(bool); main && in.Custom == nil {
						hostPage(n, in.Port)
					}
				}
				continue
			}
			if in.Custom == nil {
				x, _ := sm["x-runtipi"].(map[string]any)
				if main, _ := x["is_main"].(bool); main && x["internal_port"] != nil && in.Port > 0 {
					if port, err := strconv.Atoi(fmt.Sprint(x["internal_port"])); err == nil {
						add(n, in.Port, port, "tcp", true)
					}
				}
			}
			ports, _ := sm["ports"].([]any)
			for _, pv := range ports {
				host, target, proto, ok := hostPortOf(pv)
				if !ok {
					continue
				}
				page := in.Custom != nil && in.Custom.Page.Kind == "port" && in.Custom.Page.Service == n && in.Custom.Page.Port == target && proto == "tcp"
				add(n, host, target, proto, page)
			}
		}
		if in.Custom != nil && in.Custom.Page.Kind == "fixed" {
			// a page on a port the app opens on the mini PC itself
			svc := ""
			for _, n := range names {
				sm, _ := services[n].(map[string]any)
				if nm, _ := sm["network_mode"].(string); nm == "host" && svc == "" {
					svc = n
				}
			}
			hostPage(svc, in.Custom.Page.Port)
		}
		return out
	}
	for _, s := range p.services {
		if s.NetworkMode != "" {
			if s.NetworkMode == "host" && s.IsMain {
				hostPage(s.Name, in.Port)
			}
			continue
		}
		if s.IsMain && s.InternalPort.String() != "" && in.Port > 0 {
			if port, err := strconv.Atoi(s.InternalPort.String()); err == nil {
				add(s.Name, in.Port, port, "tcp", true)
			}
		}
		for _, ap := range s.AddPorts {
			h, _ := strconv.Atoi(ap.HostPort.String())
			c, _ := strconv.Atoi(ap.ContainerPort.String())
			if c == 0 {
				continue
			}
			if ap.TCP == nil || *ap.TCP {
				add(s.Name, h, c, "tcp", false)
			}
			if ap.UDP != nil && *ap.UDP {
				add(s.Name, h, c, "udp", false)
			}
		}
	}
	return out
}

// --- ports on this mini PC -------------------------------------------------

// hostPorts tells, for every port published on this computer, which project (or container) has it.
func hostPorts() map[string]string {
	out := map[string]string{}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, "docker", "ps", "--format", `{{.Label "com.docker.compose.project"}}	{{.Names}}	{{.Ports}}`).Output()
	if err != nil {
		return out
	}
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		f := strings.SplitN(line, "\t", 3)
		if len(f) < 3 {
			continue
		}
		who := f[0]
		if who == "" {
			who = "container:" + f[1]
		}
		for _, p := range strings.Split(f[2], ", ") {
			// 0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 0.0.0.0:7000-7002->7000-7002/udp
			hostSide, inside, ok := strings.Cut(p, "->")
			if !ok {
				continue
			}
			i := strings.LastIndex(hostSide, ":")
			proto := "tcp"
			if _, pr, ok := strings.Cut(inside, "/"); ok {
				proto = pr
			}
			if i < 0 {
				continue
			}
			ip := strings.Trim(hostSide[:i], "[]")
			lo, hi := hostSide[i+1:], ""
			lo, hi, _ = strings.Cut(lo, "-")
			a, err := strconv.Atoi(lo)
			if err != nil {
				continue
			}
			z := a
			if hi != "" {
				z, _ = strconv.Atoi(hi)
			}
			for port := a; port <= z && port-a < 2000; port++ {
				k := fmt.Sprintf("%d/%s", port, proto)
				if strings.HasPrefix(ip, "127.") && out[k] == "" {
					out[k+"@lo"] = who // only on this computer itself: doesn't stop another app from having it at home
					continue
				}
				out[k] = who
			}
		}
	}
	return out
}

// portFree tells whether nothing on this computer listens on the port.
func portFree(port int, proto string) bool {
	if proto == "udp" {
		c, err := net.ListenPacket("udp", fmt.Sprintf(":%d", port))
		if err != nil {
			return false
		}
		c.Close()
		return true
	}
	l, err := net.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		return false
	}
	l.Close()
	return true
}

// PortClash is a port of a compose file that something else on this mini PC has already.
type PortClash struct {
	Port  int    `json:"port"`
	Proto string `json:"proto"`
	By    string `json:"by"` // who has it, in words
}

// whoHas names who uses a port on this computer, or "" when it is free (or the app's own).
func (m *Manager) whoHas(port int, proto, self string, used map[string]string) string {
	k := fmt.Sprintf("%d/%s", port, proto)
	who, taken := used[k]
	if taken && who == self {
		return ""
	}
	if taken {
		if strings.HasPrefix(who, "zeroos-") {
			if a, err := m.Get(strings.TrimPrefix(who, "zeroos-")); err == nil {
				return a.Name
			}
		}
		if strings.HasPrefix(who, "container:") {
			return "the container " + strings.TrimPrefix(who, "container:")
		}
		return "the compose project " + who
	}
	// not a container: maybe ZeroOS itself, or another program
	if !portFree(port, proto) {
		return "another program on this mini PC"
	}
	return ""
}

// Clashes lists the ports of a compose file that are taken on this mini PC.
func (m *Manager) Clashes(ports []CustomPort, self string) []PortClash {
	used := hostPorts()
	out := []PortClash{}
	for _, p := range ports {
		host, err := strconv.Atoi(p.Published)
		if err != nil || host <= 0 {
			continue
		}
		if who := m.whoHas(host, p.Proto, project(self), used); who != "" {
			out = append(out, PortClash{Port: host, Proto: p.Proto, By: who})
		}
	}
	return out
}

// planHost decides which ports go on this mini PC as written. A port another
// app already has stays only on the app's own address; without one, the app
// can't start, the same as with Docker itself.
func (m *Manager) planHost(a *App, ports []AppPort) (map[string]bool, []AppPort, error) {
	used := hostPorts()
	off := map[string]bool{}
	for i, p := range ports {
		if p.Host <= 0 || p.HostNet {
			continue // Docker doesn't publish it: the app opens it itself
		}
		who := m.whoHas(p.Host, p.Proto, project(a.ID), used)
		if who == "" {
			continue
		}
		if !p.Own {
			return nil, nil, fmt.Errorf("%s needs port %d (%s) on this mini PC, but %s already uses it. Stop that first, or give %s its own address on the home network.", a.Name, p.Host, strings.ToUpper(p.Proto), who, a.Name)
		}
		off[portKey(p.Service, p.Host, p.Proto)] = true
		ports[i].Off = true
	}
	return off, ports, nil
}

// --- playit's way in -------------------------------------------------------

// Tunnels makes and removes playit tunnels; the server provides it.
type Tunnels interface {
	// Ensure makes the tunnels the app doesn't have yet, removes the ones it no
	// longer needs, and returns each one's public address by its key ("" while
	// playit is still handing it out).
	Ensure(a *App, want []TunnelWant) (map[string]string, error)
	// Addresses returns the public address of each of the app's tunnels, by key.
	Addresses(appID string) map[string]string
	// Drop removes all of the app's tunnels.
	Drop(appID string)
}

// TunnelWant is a tunnel an app needs: to a port on this computer.
type TunnelWant struct {
	Key   string // the port's key (part/port inside/protocol, or part/port/both)
	Name  string
	Local int
	Proto string // tcp, udp or both
}

// tunnelPorts gives each port a way in for playit's agent: the port on the mini
// PC itself when it has one, else one on this computer only. The choice is kept,
// so the tunnel (and its public address) stays the same.
func (m *Manager) tunnelPorts(a *App, ports []AppPort) ([]AppPort, map[string][]string, []TunnelWant) {
	if a.Settings.TunnelPorts == nil {
		a.Settings.TunnelPorts = map[string]int{}
	}
	extra := map[string][]string{}
	var want []TunnelWant
	taken := map[int]bool{}
	for _, v := range a.Settings.TunnelPorts {
		taken[v] = true
	}
	// a port with both TCP and UDP gets one tunnel for both, with one public port
	both := map[string]bool{}
	for _, p := range ports {
		for _, q := range ports {
			if p.Service == q.Service && p.Container == q.Container && p.Host == q.Host && p.Proto == "tcp" && q.Proto == "udp" {
				both[fmt.Sprintf("%s/%d", p.Service, p.Container)] = true
			}
		}
	}
	seen := map[string]bool{}
	keep := map[string]int{}
	for i, p := range ports {
		if !a.reachedOutside(p) {
			continue
		}
		proto, key := p.Proto, p.key()
		if both[fmt.Sprintf("%s/%d", p.Service, p.Container)] {
			proto, key = "both", fmt.Sprintf("%s/%d/both", p.Service, p.Container)
		}
		local, have := a.Settings.TunnelPorts[key]
		onHost := p.Host > 0 && !p.Off
		if p.HostNet {
			have, local = true, p.Host // it is on the mini PC itself; nothing can be added there
		}
		if !have || local == 0 || (local == p.Host && !onHost) {
			if onHost {
				local = p.Host
			} else {
				local = freeLocalPort(taken, proto)
				taken[local] = true
			}
		}
		keep[key] = local
		ports[i].Local = local
		if !p.HostNet && (local != p.Host || !onHost) {
			spec := fmt.Sprintf("127.0.0.1:%d:%d", local, p.Container)
			if p.Proto == "udp" {
				spec += "/udp"
			}
			extra[p.Service] = append(extra[p.Service], spec)
		}
		if !seen[key] {
			seen[key] = true
			name := a.Name
			if !p.Page || proto != "tcp" {
				name = fmt.Sprintf("%s %d", a.Name, p.Container)
			}
			want = append(want, TunnelWant{Key: key, Name: name, Local: local, Proto: proto})
		}
	}
	a.Settings.TunnelPorts = keep
	return ports, extra, want
}

// reachedOutside tells whether a port is reached from outside (when the app is).
func (a *App) reachedOutside(p AppPort) bool {
	if a.Settings.Outside == nil {
		return true
	}
	for _, k := range a.Settings.Outside {
		if k == p.key() {
			return true
		}
	}
	return false
}

func freeLocalPort(taken map[int]bool, proto string) int {
	used := hostPorts()
	for p := 31000; p < 40000; p++ {
		if taken[p] || used[fmt.Sprintf("%d/tcp", p)] != "" || used[fmt.Sprintf("%d/udp", p)] != "" {
			continue
		}
		if (proto == "udp" || portFree(p, "tcp")) && (proto == "tcp" || portFree(p, "udp")) {
			return p
		}
	}
	return 0
}

// tunnelKey is the key of the tunnel that carries a port.
func tunnelKey(a *App, p AppPort) string {
	if _, ok := a.Settings.TunnelPorts[fmt.Sprintf("%s/%d/both", p.Service, p.Container)]; ok {
		return fmt.Sprintf("%s/%d/both", p.Service, p.Container)
	}
	return p.key()
}

// --- addresses -------------------------------------------------------------

// Address is where an app is reached.
type Address struct {
	URL  string `json:"url"`  // its page, or host:port for an app without one
	Host string `json:"host"` // name or IP address
	Port int    `json:"port"`
	Home string `json:"home"` // its page at home
}

// reach fills in where each port is reached, at home and from outside.
func (m *Manager) reach(a *App, ports []AppPort, tunnels map[string]string) []AppPort {
	host := hostIP()
	var lanIP string
	if a.Settings.LAN != nil {
		lanIP = a.Settings.LAN.IP
	}
	fw := a.Settings.Forward
	for i, p := range ports {
		switch {
		case p.Own && lanIP != "":
			ports[i].Home = net.JoinHostPort(lanIP, strconv.Itoa(p.Container))
		case p.Host > 0 && !p.Off:
			ports[i].Home = net.JoinHostPort(host, strconv.Itoa(p.Host))
		}
		switch a.NetOf() {
		case NetPlayit:
			ports[i].Outside = tunnels[tunnelKey(a, p)]
		case NetForward:
			if fw != nil && fw.Public != "" {
				for _, f := range fw.Ports {
					if f.Service == p.Service && f.Int == p.Container && f.Proto == p.Proto && (f.OK || (fw.Way != "upnp" && fw.Way != "natpmp")) {
						ports[i].Outside = net.JoinHostPort(fw.Public, strconv.Itoa(f.Ext))
					}
				}
			}
		}
	}
	return ports
}

// addressOf is the app's address, the one it is told: from outside when it is
// reached from outside, else at home.
func addressOf(a *App, ports []AppPort) Address {
	var main *AppPort
	for i := range ports {
		if ports[i].Page {
			main = &ports[i]
			break
		}
	}
	if main == nil {
		for i := range ports {
			if ports[i].Proto == "tcp" || main == nil {
				main = &ports[i]
				if ports[i].Proto == "tcp" {
					break
				}
			}
		}
	}
	if main == nil {
		return Address{}
	}
	where := main.Home
	if a.NetOf() != NetHome && main.Outside != "" {
		where = main.Outside
	}
	h, p, _ := net.SplitHostPort(where)
	port, _ := strconv.Atoi(p)
	out := Address{Host: h, Port: port}
	if main.Page || (!a.NoGUI && main.Proto == "tcp") {
		out.URL = webURL(a.Scheme(), where)
		if main.Home != "" {
			out.Home = webURL(a.Scheme(), main.Home) + a.URLSuffix
		}
	} else {
		out.URL = where
	}
	return out
}

func webURL(scheme, hostport string) string {
	h, p, err := net.SplitHostPort(hostport)
	if err != nil {
		return scheme + "://" + hostport
	}
	if (scheme == "http" && p == "80") || (scheme == "https" && p == "443") {
		return scheme + "://" + bracket(h)
	}
	return scheme + "://" + net.JoinHostPort(h, p)
}

func bracket(h string) string {
	if strings.Contains(h, ":") {
		return "[" + h + "]"
	}
	return h
}

// addressVars are the settings a compose file can use for the app's address.
func addressVars(addr Address, ports []AppPort) map[string]string {
	out := map[string]string{"ZEROOS_ADDRESS": addr.URL, "ZEROOS_HOST": addr.Host, "ZEROOS_PORT": "", "ZEROOS_HOME_ADDRESS": addr.Home}
	if addr.Port > 0 {
		out["ZEROOS_PORT"] = strconv.Itoa(addr.Port)
	}
	for _, p := range ports {
		where := p.Outside
		if where == "" {
			where = p.Home
		}
		name := fmt.Sprintf("ZEROOS_ADDRESS_%d", p.Container)
		if p.Proto == "udp" {
			name += "_UDP"
		}
		out[name] = where
	}
	return out
}

// tellValue writes the app's address the way a setting already holds one:
// a whole web address stays one, a bare name or address stays bare.
func tellValue(old string, addr Address) string {
	if addr.Host == "" {
		return old
	}
	hostport := addr.Host
	if addr.Port > 0 && !(addr.Port == 80 && strings.HasPrefix(addr.URL, "http://")) && !(addr.Port == 443 && strings.HasPrefix(addr.URL, "https://")) {
		hostport = net.JoinHostPort(addr.Host, strconv.Itoa(addr.Port))
	}
	if i := strings.Index(old, "://"); i >= 0 {
		rest := old[i+3:]
		path := ""
		if j := strings.IndexAny(rest, "/?#"); j >= 0 {
			path = rest[j:]
		}
		scheme := old[:i]
		if u := addr.URL; strings.HasPrefix(u, "https://") && (scheme == "http" || scheme == "https") {
			scheme = "https"
		} else if strings.HasPrefix(u, "http://") && scheme == "https" {
			scheme = "http"
		}
		return scheme + "://" + hostport + path
	}
	return hostport
}

// --- port forwarding -------------------------------------------------------

// Forwarding is how an app's ports are forwarded by the router.
type Forwarding struct {
	Way     string    `json:"way"`    // upnp or natpmp: the router does it when asked; manual: you set it up in the router
	Public  string    `json:"public"` // the home's address on the internet
	Ports   []FwdPort `json:"ports"`
	Problem string    `json:"problem,omitempty"` // why it can't work, in words
	At      int64     `json:"at"`                // when the router was last asked
}

// FwdPort is one port the router forwards.
type FwdPort struct {
	Service string `json:"service"`
	Ext     int    `json:"ext"`   // the port on the internet
	To      string `json:"to"`    // the address at home it goes to
	Int     int    `json:"int"`   // the port there
	Proto   string `json:"proto"` // tcp or udp
	OK      bool   `json:"ok"`    // the router said yes
}

// forwardTargets lists what the router has to forward for the app.
func forwardTargets(a *App, ports []AppPort) []FwdPort {
	var out []FwdPort
	host := hostIP()
	for _, p := range ports {
		if !a.reachedOutside(p) {
			continue
		}
		f := FwdPort{Service: p.Service, Proto: p.Proto, Int: p.Container}
		switch {
		case p.Own && a.Settings.LAN != nil:
			f.To = a.Settings.LAN.IP
		case p.Host > 0 && !p.Off:
			f.To, f.Int = host, p.Host
		default:
			continue
		}
		f.Ext = p.Host
		if f.Ext <= 0 {
			f.Ext = p.Container
		}
		out = append(out, f)
	}
	return out
}

// portmapReply is what the port mapping helper says.
type portmapReply struct {
	Way      string `json:"way"`
	External string `json:"external"`
	OK       []bool `json:"ok"`
	Error    string `json:"error,omitempty"`
}

// askRouter asks the router to forward the ports, from the address each one
// goes to: routers only take such requests for the device asking.
func (m *Manager) askRouter(a *App, want []FwdPort, remove bool) *Forwarding {
	fw := &Forwarding{Ports: want, At: time.Now().Unix()}
	byTo := map[string][]int{}
	for i, f := range want {
		byTo[f.To] = append(byTo[f.To], i)
	}
	host := hostIP()
	for to, idx := range byTo {
		args := []string{"_portmap"}
		if remove {
			args = append(args, "del")
		} else {
			args = append(args, "add")
		}
		for _, i := range idx {
			f := want[i]
			args = append(args, fmt.Sprintf("%s:%d:%d", f.Proto, f.Ext, f.Int))
		}
		args = append(args, "--name", "ZeroOS "+a.Name)
		if h := findHome(); h.Gateway != nil {
			args = append(args, "--via", h.Gateway.String(), to)
		}
		var cmd *exec.Cmd
		self, _ := os.Executable()
		if to == host {
			cmd = exec.Command(self, args...)
		} else {
			c := m.lanContainer(a.ID)
			if c == "" {
				fw.Problem = a.Name + " isn't running, so its ports can't be forwarded yet."
				continue
			}
			pid, _ := exec.Command("docker", "inspect", "-f", "{{.State.Pid}}", c).Output()
			cmd = exec.Command("nsenter", append([]string{"-t", strings.TrimSpace(string(pid)), "-n", self}, args...)...)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
		out, err := exec.CommandContext(ctx, cmd.Path, cmd.Args[1:]...).Output()
		cancel()
		var r portmapReply
		if err != nil || json.Unmarshal(out, &r) != nil {
			log.Printf("portmap: %v %s", err, out)
			r = portmapReply{Way: "manual", Error: "ZeroOS couldn't ask the router."}
		}
		if r.Way != "" && (fw.Way == "" || fw.Way == "manual") {
			fw.Way = r.Way
		}
		if r.External != "" {
			fw.Public = r.External
		}
		for j, i := range idx {
			if j < len(r.OK) {
				fw.Ports[i].OK = r.OK[j]
			}
		}
	}
	if fw.Way == "" {
		fw.Way = "manual"
	}
	// what the internet sees is what counts: a router behind another one, or a
	// shared internet address (CGNAT), can't be reached however ports are forwarded
	seen := PublicIP()
	if fw.Public == "" {
		fw.Public = seen
	} else if seen != "" && seen != fw.Public {
		fw.Problem = fmt.Sprintf("Your router's internet address is %s, but the internet sees your home as %s. There is another router in between, or your internet provider shares one address between many homes, so port forwarding can't reach %s. Use playit instead.", fw.Public, seen, a.Name)
		fw.Public = seen
	} else if ip := net.ParseIP(fw.Public); ip != nil && (ip.IsPrivate() || cgnat.Contains(ip)) {
		fw.Problem = fmt.Sprintf("Your internet provider shares one internet address between many homes, so port forwarding can't reach %s. Use playit instead.", a.Name)
	}
	if fw.Public == "" && fw.Problem == "" {
		fw.Problem = "ZeroOS couldn't find your home's address on the internet. Check that this mini PC is online."
	}
	return fw
}

var cgnat = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}

var publicIPURLs = func() []string {
	if v := os.Getenv("ZEROOS_PUBLIC_IP_URLS"); v != "" { // for testing in a pretend home
		return strings.Fields(v)
	}
	return []string{"https://api.ipify.org", "https://ipv4.icanhazip.com"}
}()

// PublicIP asks the internet what this home's address is.
var PublicIP = func() string {
	client := &http.Client{Timeout: 8 * time.Second}
	for _, u := range publicIPURLs {
		resp, err := client.Get(u)
		if err != nil {
			continue
		}
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 100))
		resp.Body.Close()
		if ip := net.ParseIP(strings.TrimSpace(string(b))); ip != nil && ip.To4() != nil {
			return ip.String()
		}
	}
	return ""
}

// --- the app's network, all together --------------------------------------

// NetInfo is everything about how an app is reached, for its page.
type NetInfo struct {
	HostIP  string      `json:"hostIp"`  // the mini PC's own address at home
	OwnIP   string      `json:"ownIp"`   // the app's own address at home ("" when it has none)
	HostNet bool        `json:"hostNet"` // a part of it runs on the mini PC's own network
	Way     string      `json:"way"`
	Ports   []AppPort   `json:"ports"`
	Address Address     `json:"address"`
	Forward *Forwarding `json:"forward,omitempty"`
}

// Network says how the app is reached right now.
func (m *Manager) Network(a *App) NetInfo {
	plan, in, err := m.planFor(a)
	if err != nil {
		return NetInfo{Way: a.NetOf(), Ports: []AppPort{}}
	}
	ports := m.markPorts(a, plan, in)
	tunnels := map[string]string{}
	if a.NetOf() == NetPlayit && m.Tunnels != nil {
		tunnels = m.Tunnels.Addresses(a.ID)
	}
	ports = m.reach(a, ports, tunnels)
	if ports == nil {
		ports = []AppPort{}
	}
	out := NetInfo{HostIP: hostIP(), Way: a.NetOf(), Ports: ports, Address: addressOf(a, ports), Forward: a.Settings.Forward, HostNet: plan.usesHostNet()}
	if a.Settings.LAN != nil && plan.lanService(in) != "" {
		out.OwnIP = a.Settings.LAN.IP
	}
	return out
}

// usesHostNet tells whether a part runs on the computer's own network.
func (p *composePlan) usesHostNet() bool {
	if p.yamlDoc != nil {
		services, _ := p.yamlDoc["services"].(map[string]any)
		for _, s := range services {
			sm, _ := s.(map[string]any)
			if nm, _ := sm["network_mode"].(string); nm == "host" {
				return true
			}
		}
		return false
	}
	for _, s := range p.services {
		if s.NetworkMode == "host" {
			return true
		}
	}
	return false
}

// HomeAddress is where the app is reached at home, for lists: its page, else
// its own address, else the mini PC's (apps on the mini PC's own network, or
// with no ports at all, are there).
func (n NetInfo) HomeAddress() string {
	if n.Address.Home != "" {
		return strings.TrimPrefix(strings.TrimPrefix(n.Address.Home, "http://"), "https://")
	}
	for _, p := range n.Ports {
		if p.Home != "" {
			return p.Home
		}
	}
	if n.OwnIP != "" {
		return n.OwnIP
	}
	return n.HostIP
}

// planFor reads the app's recipe and what is known about where it runs.
func (m *Manager) planFor(a *App) (*composePlan, buildInput, error) {
	plan, err := loadCompose(m.recipeDir(a.ID))
	if err != nil {
		return nil, buildInput{}, err
	}
	in := buildInput{AppID: a.ID, Port: a.Port}
	if cfg, ok := readCustom(m.recipeDir(a.ID)); ok {
		in.Custom = &cfg.Custom
	}
	in.LAN = a.Settings.LAN
	return plan, in, nil
}

// markPorts lists the app's ports with which are on its own address and which were left off the mini PC.
func (m *Manager) markPorts(a *App, plan *composePlan, in buildInput) []AppPort {
	ports := plan.ports(in)
	lan := ""
	if in.LAN != nil {
		lan = plan.lanService(in)
	}
	off := map[string]bool{}
	for _, k := range a.Settings.Off {
		off[k] = true
	}
	for i, p := range ports {
		ports[i].Own = lan != "" && p.Service == lan && !p.HostNet
		ports[i].Off = off[portKey(p.Service, p.Host, p.Proto)]
		if k := tunnelKey(a, p); a.Settings.TunnelPorts != nil {
			ports[i].Local = a.Settings.TunnelPorts[k]
		}
	}
	return ports
}

// ErrNoTunnels means playit couldn't make the tunnels.
var ErrNoTunnels = errors.New("playit couldn't make the tunnels")

// Forward asks the router to forward the app's ports, and keeps what it said.
// When the home's internet address changed since the app was told it, the app
// is started again with the new one.
func (m *Manager) Forward(a *App) {
	if a.NetOf() != NetForward {
		return
	}
	plan, in, err := m.planFor(a)
	if err != nil {
		return
	}
	want := forwardTargets(a, m.markPorts(a, plan, in))
	// its way out through the router has to be in place for answers to forwarded ports
	if c := m.lanContainer(a.ID); c != "" {
		if h := findHome(); h.Why == "" {
			_ = fixHostRoute(c, h)
		}
	}
	was := ""
	if a.Settings.Forward != nil {
		was = a.Settings.Forward.Public
	}
	fw := m.askRouter(a, want, false)
	cur, err := m.Get(a.ID)
	if err != nil || cur.NetOf() != NetForward {
		return
	}
	cur.Settings.Forward = fw
	m.saveSettings(cur)
	if fw.Problem == "" && was != "" && fw.Public != "" && was != fw.Public {
		m.c.Log("system", "got a new internet address for", fmt.Sprintf("%s (%s)", cur.Name, fw.Public), cur.ID, true, "")
		if cur.Settings.Desired == "running" && m.lock(cur.ID) {
			if m.writeCompose(cur.ID, false) == nil {
				_ = m.compose(cur.ID, nil, "up", "-d")
			}
			m.unlock(cur.ID)
		}
	}
}

// Unforward asks the router to stop forwarding the app's ports.
func (m *Manager) Unforward(a *App) {
	if fw := a.Settings.Forward; fw != nil && (fw.Way == "upnp" || fw.Way == "natpmp") {
		m.askRouter(a, fw.Ports, true)
	}
}

// KeepForwards asks the router again now and then: forwards it was asked for
// run out, and the home's internet address can change. It never returns.
func (m *Manager) KeepForwards() {
	for {
		time.Sleep(20 * time.Minute)
		list, err := m.List()
		if err != nil {
			continue
		}
		for _, a := range list {
			if a.NetOf() == NetForward && a.Settings.Desired == "running" && a.State != "installing" {
				m.Forward(a)
			}
		}
	}
}

// SetNet changes how the app is reached. The app starts again, told its new address.
func (m *Manager) SetNet(id, way string) error {
	switch way {
	case NetHome, NetPlayit, NetForward:
	default:
		return errors.New("Choose how people reach the app.")
	}
	if !m.lock(id) {
		return ErrBusy
	}
	defer m.unlock(id)
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	if a.NetOf() == way {
		return nil
	}
	if a.NetOf() == NetForward {
		m.Unforward(a)
	}
	old := a.Settings.Net
	a.Settings.Net, a.Settings.Forward = way, nil
	m.saveSettings(a)
	if err := m.writeCompose(id, false); err != nil {
		if b, e := m.Get(id); e == nil {
			b.Settings.Net = old
			m.saveSettings(b)
		}
		return err
	}
	if a.NetOf() == NetPlayit {
		b, _ := m.Get(id)
		for end := time.Now().Add(90 * time.Second); b != nil && time.Now().Before(end) && !m.addressKnown(b); time.Sleep(3 * time.Second) {
		}
		_ = m.writeCompose(id, false)
	}
	if a.Settings.Desired == "running" {
		out := &Job{}
		if err := m.compose(id, out, "up", "-d", "--remove-orphans"); err != nil {
			return errors.New(startProblem(a.Name, out.Lines))
		}
		if way == NetForward {
			if b, err := m.Get(id); err == nil {
				m.Forward(b)
			}
		}
	}
	return nil
}

// AdoptTunnel makes an app that was shared online the older way (one playit
// tunnel to its page) an app reached through playit, keeping that tunnel.
func (m *Manager) AdoptTunnel(id string) {
	a, err := m.Get(id)
	if err != nil || a.Settings.Net != "" {
		return
	}
	plan, in, err := m.planFor(a)
	if err != nil {
		return
	}
	a.Settings.Net = NetPlayit
	a.Settings.Outside = []string{}
	a.Settings.TunnelPorts = map[string]int{}
	for _, p := range m.markPorts(a, plan, in) {
		if p.Page {
			a.Settings.Outside = append(a.Settings.Outside, p.key())
			a.Settings.TunnelPorts[p.key()] = a.PublicPort()
		}
	}
	m.saveSettings(a)
}

// StorePorts lists the ports a store app would publish, for its install questions.
func (m *Manager) StorePorts(sa *StoreApp) []AppPort {
	plan, err := loadCompose(sa.dir)
	if err != nil {
		return []AppPort{}
	}
	in := buildInput{AppID: sa.ID, Port: sa.catPort}
	if in.Port == 0 {
		in.Port = sa.fixedPort
	}
	if in.Port == 0 {
		in.Port = 1 // just so the page shows up
	}
	if cfg, ok := readCustom(sa.dir); ok {
		in.Custom = &cfg.Custom
	}
	ports := plan.ports(in)
	disc := map[int]bool{}
	for _, d := range sa.discovery {
		disc[d] = true
	}
	out := []AppPort{}
	for _, p := range ports {
		if p.Host == 1 {
			p.Host = 0
		}
		// ports for finding the app at home don't go outside
		p.HomeOnly = disc[p.Container] || (p.Proto == "udp" && (p.Container == 1900 || p.Container == 5353 || p.Container == 7359))
		out = append(out, p)
	}
	return out
}

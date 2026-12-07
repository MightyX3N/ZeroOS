package apps

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/MightyX3N/zeroos/internal/core"
	"gopkg.in/yaml.v3"
)

// Your own apps, from a docker-compose.yml.
//
// A pasted compose file becomes an app like any other: an icon, Open, its
// address, updates with undo. It runs exactly as written, the way
// "docker compose up -d" runs it in a folder of its own: same ports, same
// folders, same everything. ZeroOS only adds, in a file of its own next to it
// (see customOverride): its label, the app's own home address, the folders you
// chose on the NAS for the ones written, and the app's address in the settings
// you chose to tell it.

// CustomPage says where the app's page is.
type CustomPage struct {
	Kind    string `json:"kind"`    // "port": a published port; "fixed": the app listens on this port itself; "none": no page
	Service string `json:"service"` // for "port"
	Port    int    `json:"port"`    // container port for "port", the port itself for "fixed"
}

// customInfo is what a custom app's recipe adds to its compose file.
type customInfo struct {
	Page CustomPage `json:"page"`
	Casa bool       `json:"casa,omitempty"` // converted from the CasaOS store
}

// customConfig is the config.json of a custom app's recipe.
type customConfig struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Available bool       `json:"available"`
	Version   string     `json:"version"`
	NoGUI     bool       `json:"no_gui"`
	Custom    customInfo `json:"custom"`
}

// CustomPort is a port a compose file publishes.
type CustomPort struct {
	Service   string `json:"service"`
	Container int    `json:"container"`
	Published string `json:"published"`
	Proto     string `json:"proto"`
}

// CustomFolder is a folder on this computer that a compose file names.
type CustomFolder struct {
	Key       string `json:"key"` // as written in the file
	Service   string `json:"service"`
	Container string `json:"container"` // where the app sees it
}

// CustomCheck is what ZeroOS found in a compose file.
type CustomCheck struct {
	Services []string       `json:"services"` // "name (image)"
	Ports    []CustomPort   `json:"ports"`
	Folders  []CustomFolder `json:"folders"`  // folders of this computer it names: kept, or swapped for one picked
	Vars     []string       `json:"vars"`     // ${NAMES} the file expects to be filled in
	Warnings []string       `json:"warnings"` // things it may do to the whole computer
	HostNet  bool           `json:"hostNet"`  // a part runs on the computer's own network
	Addr     []AddrSetting  `json:"addr"`     // settings that look like the app's own address
	AddrVars []string       `json:"addrVars"` // ${NAMES} that look like the app's own address
	Files    []string       `json:"files"`    // files it reads that aren't in a compose file (env_file)
	Clashes  []PortClash    `json:"clashes"`  // ports another app has on this mini PC already
}

// AddrSetting is a setting in a compose file that holds the app's own address.
type AddrSetting struct {
	Service string `json:"service"`
	Key     string `json:"key"`
	Value   string `json:"value"`
}

// addrName: settings named like these hold where the app itself is reached.
var addrName = regexp.MustCompile(`(?i)(^|_)(URL|URI|DOMAIN|DOMAINS|HOST|HOSTNAME|ADDRESS|ADDR|ORIGIN|ORIGINS|BASE|ENDPOINT|SERVER_NAME|FQDN)(_|$)`)

// notOwnAddr: ... unless they are about something else the app talks to.
var notOwnAddr = regexp.MustCompile(`(?i)(DB|DATABASE|POSTGRES|PG|MYSQL|MARIADB|MONGO|REDIS|VALKEY|MEMCACHE|SMTP|MAIL|IMAP|LDAP|OLLAMA|OPENAI|S3|MINIO|ELASTIC|PROXY|UPSTREAM|BACKEND|API_BASE|WEBHOOK|DNS|NTP|MQTT|BROKER|AMQP|RABBIT|KAFKA|CACHE|SEARCH|TRACKER|PEER|REMOTE|DOCKER|CALLBACK|OAUTH|OIDC|AUTH|SSO|SENTRY|METRICS|OTEL|LOKI|PROMETHEUS|INFLUX|GOTIFY|NTFY|TURN|STUN|LISTEN|BIND|INTERNAL|LOCAL|PRIVATE)`)

// looksLikeOwnAddress tells whether a written value is a web address or name
// of this app (not another part of the same compose file).
func looksLikeOwnAddress(v string, parts map[string]bool) bool {
	v = strings.TrimSpace(v)
	if v == "" || strings.Contains(v, "$") || strings.ContainsAny(v, " ,;") {
		return false
	}
	host := v
	if i := strings.Index(host, "://"); i >= 0 {
		host = host[i+3:]
	}
	if j := strings.IndexAny(host, "/?#"); j >= 0 {
		host = host[:j]
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if host == "" || parts[host] {
		return false
	}
	if host == "localhost" || net.ParseIP(host) != nil {
		ip := net.ParseIP(host)
		return ip == nil || !ip.IsUnspecified() // 0.0.0.0 is where it listens, not its address
	}
	return strings.Contains(host, ".") && !strings.HasSuffix(host, ".svc") && !strings.HasSuffix(host, ".internal")
}

// systemPath tells a path of the computer itself (left exactly as written)
// from a folder for files (asked for).
func systemPath(p string) bool {
	for _, pre := range []string{"/var/run/", "/run/", "/dev/", "/proc/", "/sys/", "/etc/", "/lib/", "/usr/", "/boot/", "/tmp/", "/var/lib/docker/"} {
		if strings.HasPrefix(p+"/", pre) {
			return true
		}
	}
	return p == "/"
}

// "$$" is compose's way of writing a real dollar sign; what follows it is not a variable.
var composeVar = regexp.MustCompile(`\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)`)

// givenVars are filled in by ZeroOS for every app.
var givenVars = map[string]bool{"TZ": true, "PUID": true, "PGID": true, "UID": true, "GID": true, "APP_PORT": true, "APP_DATA_DIR": true,
	"APP_ID": true, "HOST_NAME": true, "HOSTNAME": true, "APP_HOST": true, "APP_DOMAIN": true, "INTERNAL_IP": true, "ROOT_FOLDER_HOST": true}

// portSpec reads one entry of a service's "ports".
func portSpec(v any) (published string, target int, proto string, ok bool) {
	proto = "tcp"
	switch x := v.(type) {
	case int:
		return "", x, proto, true
	case string:
		s := x
		if i := strings.Index(s, "/"); i >= 0 {
			proto, s = s[i+1:], s[:i]
		}
		parts := strings.Split(s, ":")
		t, err := strconv.Atoi(parts[len(parts)-1])
		if err != nil {
			return "", 0, proto, false // a range, or something else we leave alone
		}
		if len(parts) >= 2 {
			published = parts[len(parts)-2]
		}
		return published, t, proto, true
	case map[string]any:
		switch t := x["target"].(type) {
		case int:
			target = t
		case string:
			target, _ = strconv.Atoi(t)
		}
		if p, ok := x["protocol"].(string); ok && p != "" {
			proto = p
		}
		if p, ok := x["published"]; ok {
			published = fmt.Sprint(p)
		}
		return published, target, proto, target > 0
	}
	return "", 0, proto, false
}

// volumeSpec reads one entry of a service's "volumes": source, target and whether it is a bind.
func volumeSpec(v any) (source, target string, ok bool) {
	switch x := v.(type) {
	case string:
		parts := strings.SplitN(x, ":", 3)
		if len(parts) < 2 {
			return "", parts[0], true // an anonymous volume
		}
		return parts[0], parts[1], true
	case map[string]any:
		s, _ := x["source"].(string)
		t, _ := x["target"].(string)
		return s, t, t != ""
	}
	return "", "", false
}

// CheckCompose reads a compose file and says what ZeroOS will ask and warn about.
// It refuses files ZeroOS can't run as they are, in plain words.
func CheckCompose(text string) (*CustomCheck, map[string]any, error) {
	if strings.TrimSpace(text) == "" {
		return nil, nil, errors.New("Paste a compose file first.")
	}
	if len(text) > 200_000 {
		return nil, nil, errors.New("That compose file is too big.")
	}
	var doc map[string]any
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		msg := strings.TrimPrefix(err.Error(), "yaml: ")
		return nil, nil, fmt.Errorf("ZeroOS can't read this as a compose file (%s). Check that the spaces at the start of each line are as in the original.", msg)
	}
	services, _ := doc["services"].(map[string]any)
	if len(services) == 0 {
		return nil, nil, errors.New("This compose file has no \"services:\" part, so there is nothing to run.")
	}
	out := &CustomCheck{Services: []string{}, Ports: []CustomPort{}, Folders: []CustomFolder{}, Vars: []string{}, Warnings: []string{}, Addr: []AddrSetting{}, AddrVars: []string{}, Files: []string{}, Clashes: []PortClash{}}
	parts := map[string]bool{}
	for n, s := range services {
		parts[n] = true
		if sm, ok := s.(map[string]any); ok {
			if cn, _ := sm["container_name"].(string); cn != "" {
				parts[cn] = true
			}
			if hn, _ := sm["hostname"].(string); hn != "" {
				parts[hn] = true
			}
		}
	}
	seenFile := map[string]bool{}
	names := make([]string, 0, len(services))
	for n := range services {
		names = append(names, n)
	}
	sort.Strings(names)
	warn := map[string]bool{}
	seenFolder := map[string]bool{}
	for _, n := range names {
		svc, ok := services[n].(map[string]any)
		if !ok {
			return nil, nil, fmt.Errorf("The part \"%s\" in this compose file is empty.", n)
		}
		img, _ := svc["image"].(string)
		_, builds := svc["build"]
		_, extends := svc["extends"]
		if img == "" && !builds && !extends {
			return nil, nil, fmt.Errorf("The part \"%s\" has no \"image:\", so there is nothing to run.", n)
		}
		switch {
		case img != "" && builds:
			out.Services = append(out.Services, fmt.Sprintf("%s (%s, or built from its source code if it can't be downloaded)", n, img))
		case img != "":
			out.Services = append(out.Services, fmt.Sprintf("%s (%s)", n, img))
		case builds:
			out.Services = append(out.Services, fmt.Sprintf("%s (built from its source code)", n))
		default:
			out.Services = append(out.Services, n)
		}
		// files it reads its settings from, which a pasted compose file doesn't bring
		var envFiles []any
		switch e := svc["env_file"].(type) {
		case string:
			envFiles = []any{e}
		case []any:
			envFiles = e
		}
		for _, ef := range envFiles {
			path := ""
			switch x := ef.(type) {
			case string:
				path = x
			case map[string]any:
				path, _ = x["path"].(string)
			}
			if path != "" && !strings.HasPrefix(path, "/") && !seenFile[path] {
				seenFile[path] = true
				out.Files = append(out.Files, path)
			}
		}
		if env := svc["environment"]; env != nil {
			var keys []string
			switch e := env.(type) {
			case map[string]any:
				for k := range e {
					keys = append(keys, k)
				}
			case []any:
				for _, x := range e {
					k, _, _ := strings.Cut(fmt.Sprint(x), "=")
					keys = append(keys, k)
				}
			}
			sort.Strings(keys)
			for _, k := range keys {
				v, _ := envValue(env, k)
				if addrName.MatchString(k) && !notOwnAddr.MatchString(k) && looksLikeOwnAddress(v, parts) {
					out.Addr = append(out.Addr, AddrSetting{Service: n, Key: k, Value: v})
				}
			}
		}
		if nm, _ := svc["network_mode"].(string); nm == "host" {
			out.HostNet = true
			warn["A part of it runs directly on this mini PC's network, so it can use any port."] = true
		}
		if b, _ := svc["privileged"].(bool); b {
			warn["A part of it runs with full control over this mini PC (\"privileged\")."] = true
		}
		if pid, _ := svc["pid"].(string); pid == "host" {
			warn["A part of it can see every program running on this mini PC."] = true
		}
		if ports, ok := svc["ports"].([]any); ok {
			for _, p := range ports {
				pub, target, proto, ok := portSpec(p)
				if !ok {
					continue
				}
				out.Ports = append(out.Ports, CustomPort{Service: n, Container: target, Published: pub, Proto: proto})
			}
		}
		if vols, ok := svc["volumes"].([]any); ok {
			for _, v := range vols {
				src, target, ok := volumeSpec(v)
				if !ok || src == "" {
					continue
				}
				switch {
				case strings.Contains(src, "docker.sock"):
					warn["It controls Docker on the whole mini PC (it uses the Docker socket)."] = true
				case strings.HasPrefix(src, "/") && systemPath(src):
					warn[fmt.Sprintf("It uses %s of this mini PC itself.", src)] = true
				case strings.HasPrefix(src, "/") || strings.HasPrefix(src, "~"):
					if !seenFolder[src] {
						seenFolder[src] = true
						out.Folders = append(out.Folders, CustomFolder{Key: src, Service: n, Container: target})
					}
				}
			}
		}
	}
	for w := range warn {
		out.Warnings = append(out.Warnings, w)
	}
	sort.Strings(out.Warnings)
	seen := map[string]bool{}
	for _, m := range composeVar.FindAllStringSubmatch(text, -1) {
		name, hasDefault := m[1], strings.Contains(m[2], "-")
		if name == "" {
			name = m[3]
		}
		if name == "" || hasDefault || givenVars[name] || seen[name] {
			continue
		}
		seen[name] = true
		out.Vars = append(out.Vars, name)
		if addrName.MatchString(name) && !notOwnAddr.MatchString(name) {
			out.AddrVars = append(out.AddrVars, name)
		}
	}
	return out, doc, nil
}

// checkPage makes sure the chosen page exists in the file.
func checkPage(c *CustomCheck, page CustomPage) error {
	switch page.Kind {
	case "none":
		return nil
	case "fixed":
		if page.Port < 1 || page.Port > 65535 {
			return errors.New("Type the port of the app's page, between 1 and 65535.")
		}
		return nil
	case "port":
		for _, p := range c.Ports {
			if p.Service == page.Service && p.Container == page.Port && p.Proto == "tcp" {
				return nil
			}
		}
		return errors.New("That port isn't in the compose file any more. Choose the app's page again.")
	}
	return errors.New("Choose where the app's page is.")
}

// CustomRequest is everything needed to add or change a custom app.
type CustomRequest struct {
	Name    string            `json:"name"`
	Compose string            `json:"compose"`
	Page    CustomPage        `json:"page"`
	Folders map[string]Picked `json:"folders"` // only the folders swapped for another one; the rest stay as written
	Env     map[string]string `json:"env"`
	Files   map[string]string `json:"files"`   // the files it reads its settings from, by name
	Net     string            `json:"net"`     // how it is reached: home, playit or forward
	Tell    []string          `json:"tell"`    // settings ("part/NAME") that are given its address
	Outside []string          `json:"outside"` // the ports reached from outside (none given: all)
}

// writeCustomRecipe writes a custom app's recipe (its compose file and what ZeroOS adds to it).
func writeCustomRecipe(dir, id string, req CustomRequest) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	cfg, _ := json.MarshalIndent(customConfig{ID: id, Name: req.Name, Available: true, Version: "custom",
		NoGUI: req.Page.Kind == "none", Custom: customInfo{Page: req.Page}}, "", "  ")
	if err := os.WriteFile(filepath.Join(dir, "config.json"), cfg, 0o644); err != nil {
		return err
	}
	_ = os.Remove(filepath.Join(dir, "files.json"))
	if len(req.Files) > 0 {
		b, _ := json.Marshal(req.Files)
		if err := os.WriteFile(filepath.Join(dir, "files.json"), b, 0o600); err != nil {
			return err
		}
	}
	_ = os.Remove(filepath.Join(dir, "docker-compose.json"))
	return os.WriteFile(filepath.Join(dir, "docker-compose.yml"), []byte(req.Compose), 0o644)
}

// writeProjectFiles puts the files an app's compose file reads (env_file) in
// its folder, as they were given.
func writeProjectFiles(recipe, project string) error {
	b, err := os.ReadFile(filepath.Join(recipe, "files.json"))
	if err != nil {
		return nil
	}
	var files map[string]string
	if json.Unmarshal(b, &files) != nil {
		return nil
	}
	for name, text := range files {
		p := filepath.Join(project, filepath.Clean("/"+name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			return err
		}
	}
	return nil
}

// readCustom reads a recipe's custom part, if it is a custom app's recipe.
func readCustom(dir string) (*customConfig, bool) {
	b, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		return nil, false
	}
	var c customConfig
	if json.Unmarshal(b, &c) != nil || c.Custom.Page.Kind == "" {
		return nil, false
	}
	return &c, true
}

// prepareCustom validates a request against its compose file and resolves folders.
func (m *Manager) prepareCustom(req *CustomRequest, appID string) (*CustomCheck, map[string]Picked, error) {
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || len(req.Name) > 40 {
		return nil, nil, errors.New("Give the app a name of up to 40 characters.")
	}
	chk, _, err := CheckCompose(req.Compose)
	if err != nil {
		return nil, nil, err
	}
	if err := checkPage(chk, req.Page); err != nil {
		return nil, nil, err
	}
	for _, v := range chk.Vars {
		if strings.TrimSpace(req.Env[v]) == "" {
			return nil, nil, fmt.Errorf("Fill in \"%s\". The compose file expects it.", v)
		}
	}
	for _, f := range chk.Files {
		if _, ok := req.Files[f]; !ok {
			return nil, nil, fmt.Errorf("Paste what goes in %s. The compose file reads its settings from it.", f)
		}
	}
	for name := range req.Files {
		known := false
		for _, f := range chk.Files {
			known = known || f == name
		}
		if !known {
			delete(req.Files, name)
		}
	}
	switch req.Net {
	case "", NetHome, NetPlayit, NetForward:
	default:
		return nil, nil, errors.New("Choose how people reach the app.")
	}
	folders := map[string]Picked{}
	for _, f := range chk.Folders {
		p, ok := req.Folders[f.Key]
		if !ok || p.Root == "" {
			continue // stays as written
		}
		if _, err := m.st.Resolve(p.Root, p.Path); err != nil {
			return nil, nil, err
		}
		if !m.st.RootConnected(p.Root) {
			return nil, nil, errors.New("That NAS share isn't connected right now.")
		}
		folders[f.Key] = p
	}
	return chk, folders, nil
}

func (m *Manager) portTaken(port int, exceptID string) bool {
	var id string
	return m.c.DB.QueryRow(`SELECT id FROM apps WHERE port=? AND id<>?`, port, exceptID).Scan(&id) == nil
}

// InstallCustom adds an app from a compose file.
func (m *Manager) InstallCustom(req CustomRequest, userID int64) (*Job, error) {
	id := idRe.ReplaceAllString(strings.ToLower(strings.TrimSpace(req.Name)), "-")
	id = strings.Trim(id, "-")
	if id == "" {
		id = "app"
	}
	if _, err := m.Get(id); err == nil {
		for i := 2; ; i++ {
			if _, err := m.Get(fmt.Sprintf("%s-%d", id, i)); err != nil {
				id = fmt.Sprintf("%s-%d", id, i)
				break
			}
		}
	}
	_, folders, err := m.prepareCustom(&req, id)
	if err != nil {
		return nil, err
	}
	port := customPagePort(req.Compose, req.Page)
	if req.Page.Kind == "fixed" && m.portTaken(port, id) {
		return nil, fmt.Errorf("Port %d is already the page of another app.", port)
	}
	// the recipe waits next to the app's folder until the install picks it up
	if err := writeCustomRecipe(filepath.Join(m.appDir(id), "recipe.new"), id, req); err != nil {
		return nil, err
	}
	settings, _ := json.Marshal(AppSettings{Env: cleanEnv(req.Env), Desired: "running", Version: "custom", Net: req.Net, Tell: req.Tell, Outside: req.Outside})
	fj, _ := json.Marshal(folders)
	if _, err := m.c.DB.Exec(`INSERT INTO apps(id,store_id,catalog,name,port,state,settings,folders,installed_by,created) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		id, "custom", "custom", req.Name, port, "installing", string(settings), string(fj), userID, time.Now().Unix()); err != nil {
		return nil, err
	}
	job := &Job{ID: core.RandomHex(8), AppID: id}
	m.mu.Lock()
	m.jobs[job.ID] = job
	m.mu.Unlock()
	go m.runInstall(job, id)
	return job, nil
}

// customPagePort is the port of this mini PC the app's page is on, as the
// compose file writes it (0: it isn't published there).
func customPagePort(compose string, page CustomPage) int {
	switch page.Kind {
	case "fixed":
		return page.Port
	case "port":
		var doc map[string]any
		if yaml.Unmarshal([]byte(compose), &doc) != nil {
			return 0
		}
		services, _ := doc["services"].(map[string]any)
		svc, _ := services[page.Service].(map[string]any)
		ports, _ := svc["ports"].([]any)
		for _, p := range ports {
			if host, target, proto, ok := hostPortOf(p); ok && target == page.Port && proto == "tcp" && host > 0 {
				return host
			}
		}
	}
	return 0
}

func cleanEnv(env map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range env {
		if composeVar.MatchString("${"+k+"}") && strings.TrimSpace(v) != "" {
			out[k] = strings.TrimSpace(v)
		}
	}
	return out
}

// CustomSource returns what a custom app was made from, for editing it.
func (m *Manager) CustomSource(id string) (*CustomRequest, error) {
	a, err := m.Get(id)
	if err != nil {
		return nil, err
	}
	cfg, ok := readCustom(m.recipeDir(id))
	if !ok {
		return nil, errors.New("This app came from the Store, so it has no compose file of your own.")
	}
	b, err := os.ReadFile(filepath.Join(m.recipeDir(id), "docker-compose.yml"))
	if err != nil {
		return nil, err
	}
	req := &CustomRequest{Name: a.Name, Compose: string(b), Page: cfg.Custom.Page, Folders: a.Folders, Env: a.Settings.Env, Net: a.NetOf(), Tell: a.Settings.Tell, Outside: a.Settings.Outside, Files: map[string]string{}}
	if fb, err := os.ReadFile(filepath.Join(m.recipeDir(id), "files.json")); err == nil {
		_ = json.Unmarshal(fb, &req.Files)
	}
	return req, nil
}

// EditCustom changes a custom app's compose file. It goes through the same
// steps as an update: a copy first, put back if the new file doesn't start.
func (m *Manager) EditCustom(id string, req CustomRequest, noUndo bool) (*Job, error) {
	if req.Net == "" {
		if a, err := m.Get(id); err == nil {
			req.Net = a.NetOf()
		}
	}
	a, err := m.Get(id)
	if err != nil {
		return nil, err
	}
	if _, ok := readCustom(m.recipeDir(id)); !ok {
		return nil, errors.New("This app came from the Store, so its compose file can't be changed here.")
	}
	_, folders, err := m.prepareCustom(&req, id)
	if err != nil {
		return nil, err
	}
	// folders already chosen keep their place unless picked again (an empty
	// root picked means: as written)
	chk2, _, _ := CheckCompose(req.Compose)
	for k, p := range a.Folders {
		if _, again := req.Folders[k]; again {
			continue
		}
		for _, f := range chk2.Folders {
			if f.Key == k {
				folders[k] = p
			}
		}
	}
	port := customPagePort(req.Compose, req.Page)
	if req.Page.Kind == "fixed" && m.portTaken(port, id) {
		return nil, fmt.Errorf("Port %d is already the page of another app.", port)
	}
	if !noUndo {
		need := dirSize(filepath.Join(m.appDir(id), "data"))
		need += need/10 + 200<<20
		if free := freeSpace(m.appDir(id)); free < need {
			return nil, &ErrNoSpace{Need: need, Free: free}
		}
	}
	staged := filepath.Join(m.appDir(id), "recipe.new")
	_ = os.RemoveAll(staged)
	if err := writeCustomRecipe(staged, id, req); err != nil {
		return nil, err
	}
	if !m.lock(id) {
		_ = os.RemoveAll(staged)
		return nil, ErrBusy
	}
	job := m.newJob(id)
	go func() {
		defer m.unlock(id)
		defer os.RemoveAll(staged)
		m.runUpdate(job, id, noUndo, &recipeChange{dir: staged, name: req.Name, port: port, folders: folders, env: cleanEnv(req.Env), tell: req.Tell, net: req.Net, outside: req.Outside})
	}()
	return job, nil
}

// recipeChange is an edit of a custom app, applied by runUpdate in place of a newer catalog entry.
type recipeChange struct {
	dir     string
	name    string
	port    int
	folders map[string]Picked
	env     map[string]string
	tell    []string
	net     string
	outside []string
}

package apps

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/MightyX3N/zeroos/internal/core"
	"github.com/MightyX3N/zeroos/internal/storage"
)

// App is an installed app.
type App struct {
	ID          string            `json:"id"`
	StoreID     string            `json:"storeId"`
	Catalog     string            `json:"catalog"`
	Name        string            `json:"name"`
	Port        int               `json:"-"`
	State       string            `json:"state"` // installing, running, starting, stopped, waiting, failed, crashed, removing, updating, backup
	Problem     string            `json:"problem,omitempty"`
	Settings    AppSettings       `json:"settings"`
	Folders     map[string]Picked `json:"folders"`
	InstalledBy int64             `json:"installedBy"`
	Created     int64             `json:"created"`
	NoGUI       bool              `json:"noGui"`
	URLSuffix   string            `json:"-"`
	HTTPS       bool              `json:"-"` // its page only answers over https, with a certificate of its own
	SharePort   int               `json:"-"` // the port for visitors from outside, when it differs from Port
	SharingNote string            `json:"-"`
}

// PublicPort is the port people from outside should reach. A few apps have a
// separate one, where visitors have to sign in first.
func (a *App) PublicPort() int {
	if a.SharePort > 0 {
		return a.SharePort
	}
	return a.Port
}

// AppSettings are the answers given at install time plus ZeroOS options.
type AppSettings struct {
	Env     map[string]string `json:"env"`
	GPU     bool              `json:"gpu"`
	Desired string            `json:"desired"`           // running or stopped
	Version string            `json:"version,omitempty"` // the version it runs
	Undo    *UndoPoint        `json:"undo,omitempty"`    // copy kept for undoing the last update
	// LAN is the app's own address on the home network.
	LAN *LANLease `json:"lan,omitempty"`
	// LastLAN is the address it had before, asked for again so it keeps it.
	LastLAN string `json:"lastLan,omitempty"`
	// NoBackup leaves the app out of the automatic backups.
	NoBackup bool `json:"noBackup,omitempty"`
	// NoLAN keeps this app off the home network even when apps get their own address.
	NoLAN bool `json:"noLan,omitempty"`
	// Net is how the app is reached: home (the default), playit or forward.
	Net string `json:"net,omitempty"`
	// Tell lists the settings in the compose file ("part/NAME") that are given the app's address.
	Tell []string `json:"tell,omitempty"`
	// TunnelPorts is where playit's agent reaches each port, kept so tunnels stay the same.
	TunnelPorts map[string]int `json:"tunnelPorts,omitempty"`
	// Off lists the ports left off the mini PC because another app has them there.
	Off []string `json:"off,omitempty"`
	// Forward is how the router forwards the app's ports.
	Forward *Forwarding `json:"forward,omitempty"`
	// Outside lists the ports (part/port/protocol) reached from outside; nil: all of them.
	Outside []string `json:"outside,omitempty"`
}

// Picked is a folder chosen in the folder picker.
type Picked struct {
	Root string `json:"root"` // "local" or "nas:<id>"
	Path string `json:"path"`
}

type Manager struct {
	c   *core.Core
	cat *Catalog
	st  *storage.Storage

	mu    sync.Mutex
	jobs  map[string]*Job
	frame map[string]bool
	busy  map[string]bool
	newer map[string]bool // apps whose images have a newer build to download

	plain map[string]bool // apps the catalog calls https-only that turned out to speak plain http

	// Tunnels makes playit tunnels (set by the server).
	Tunnels Tunnels

	backupsRunning atomic.Bool
	lanNetMu       sync.Mutex
	lanNext        map[string]time.Time     // when an app without a home address may ask again
	lanWait        map[string]time.Duration // how long it waited last time // the backups of all apps are being made
}

func NewManager(c *core.Core, cat *Catalog, st *storage.Storage) *Manager {
	return &Manager{c: c, cat: cat, st: st, jobs: map[string]*Job{}, frame: map[string]bool{}, busy: map[string]bool{}, newer: map[string]bool{}, plain: map[string]bool{}, lanNext: map[string]time.Time{}, lanWait: map[string]time.Duration{}}
}

func (m *Manager) appDir(id string) string { return filepath.Join(m.c.Cfg.AppsDir(), id) }
func project(id string) string             { return "zeroos-" + id }

// --- jobs (install progress) -----------------------------------------------

type Job struct {
	ID    string   `json:"id"`
	AppID string   `json:"appId"`
	Lines []string `json:"lines"`
	Step  string   `json:"step"`
	Done  bool     `json:"done"`
	Error string   `json:"error,omitempty"`
	mu    sync.Mutex
}

func (j *Job) log(s string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.Lines = append(j.Lines, s)
	if len(j.Lines) > 400 {
		j.Lines = j.Lines[len(j.Lines)-400:]
	}
}

func (j *Job) step(s string) {
	j.mu.Lock()
	j.Step = s
	j.mu.Unlock()
	j.log("» " + s)
}

func (m *Manager) Job(id string) (*Job, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	j, ok := m.jobs[id]
	if !ok {
		return nil, false
	}
	j.mu.Lock()
	cp := &Job{ID: j.ID, AppID: j.AppID, Lines: append([]string{}, j.Lines...), Step: j.Step, Done: j.Done, Error: j.Error}
	j.mu.Unlock()
	return cp, true
}

// --- reading installed apps ------------------------------------------------

func (m *Manager) scan(row interface{ Scan(...any) error }) (*App, error) {
	a := &App{}
	var settings, folders string
	if err := row.Scan(&a.ID, &a.StoreID, &a.Catalog, &a.Name, &a.Port, &a.State, &settings, &folders, &a.InstalledBy, &a.Created); err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(settings), &a.Settings)
	_ = json.Unmarshal([]byte(folders), &a.Folders)
	if a.Folders == nil {
		a.Folders = map[string]Picked{}
	}
	if sa, ok := m.cat.Get(a.StoreID); ok {
		a.NoGUI, a.URLSuffix, a.HTTPS = sa.NoGUI, sa.URLSuffix, sa.HTTPS
		m.mu.Lock()
		if m.plain[a.ID] {
			a.HTTPS = false
		}
		m.mu.Unlock()
		a.SharePort, a.SharingNote = sa.SharePort, sa.SharingNote
	}
	if a.Catalog == "custom" {
		if cfg, ok := readCustom(m.recipeDir(a.ID)); ok {
			a.NoGUI = cfg.NoGUI
		}
	}
	return a, nil
}

const appCols = `id,store_id,catalog,name,port,state,settings,folders,COALESCE(installed_by,0),created`

func (m *Manager) Get(id string) (*App, error) {
	a, err := m.scan(m.c.DB.QueryRow(`SELECT `+appCols+` FROM apps WHERE id=?`, id))
	if err != nil {
		return nil, errors.New("App not found.")
	}
	return a, nil
}

func (m *Manager) List() ([]*App, error) {
	rows, err := m.c.DB.Query(`SELECT ` + appCols + ` FROM apps ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*App
	for rows.Next() {
		a, err := m.scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, nil
}

func (m *Manager) setState(id, state string) {
	_, _ = m.c.DB.Exec(`UPDATE apps SET state=? WHERE id=?`, state, id)
}

func (m *Manager) saveSettings(a *App) {
	s, _ := json.Marshal(a.Settings)
	f, _ := json.Marshal(a.Folders)
	_, _ = m.c.DB.Exec(`UPDATE apps SET settings=?, folders=? WHERE id=?`, string(s), string(f), a.ID)
}

// UsesNAS reports the NAS roots an app depends on.
func (a *App) NASRoots() []string {
	var out []string
	for _, p := range a.Folders {
		if strings.HasPrefix(p.Root, "nas:") {
			out = append(out, p.Root)
		}
	}
	return out
}

// localURL is where the app's page is, as seen from this computer itself: its
// port on the mini PC, or, when it has none there, the container's own address.
func (m *Manager) localURL(a *App) string {
	if plan, in, err := m.planFor(a); err == nil {
		for _, p := range m.markPorts(a, plan, in) {
			if !p.Page || (p.Host > 0 && !p.Off) {
				continue
			}
			if ip := containerIP(a.ID, p.Service); ip != "" {
				return fmt.Sprintf("%s://%s%s", a.Scheme(), net.JoinHostPort(ip, strconv.Itoa(p.Container)), a.URLSuffix)
			}
		}
	}
	return fmt.Sprintf("%s://127.0.0.1:%d%s", a.Scheme(), a.Port, a.URLSuffix)
}

// containerIP is a running part's address on the app's private network.
func containerIP(id, service string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, "docker", "ps", "-q", "--filter", "label=com.docker.compose.project="+project(id), "--filter", "label=com.docker.compose.service="+service).Output()
	f := strings.Fields(string(out))
	if len(f) == 0 {
		return ""
	}
	b, _ := exec.CommandContext(ctx, "docker", "inspect", "-f", `{{range $k, $v := .NetworkSettings.Networks}}{{if ne $k "`+lanNet+`"}}{{$v.IPAddress}} {{end}}{{end}}`, f[0]).Output()
	if g := strings.Fields(string(b)); len(g) > 0 {
		return g[0]
	}
	return ""
}

// Scheme is how the app's page is spoken to: http, or https for the few apps that insist.
func (a *App) Scheme() string {
	if a.HTTPS {
		return "https"
	}
	return "http"
}

// CheckScheme corrects an app the catalog marks as https-only when its page
// in fact speaks plain http (the catalogs get this wrong now and then).
func (m *Manager) CheckScheme(a *App) {
	if !a.HTTPS || a.NoGUI {
		return
	}
	resp, err := probeClient(3 * time.Second).Get(m.localURL(a))
	if err == nil {
		resp.Body.Close()
		return
	}
	if strings.Contains(err.Error(), "HTTP response to HTTPS client") {
		m.mu.Lock()
		m.plain[a.ID] = true
		m.mu.Unlock()
		a.HTTPS = false
	}
}

// probeClient asks an app on this computer for its page. Apps with an https
// page sign their own certificate, which is fine for a visit from next door.
func probeClient(wait time.Duration) *http.Client {
	return &http.Client{Timeout: wait, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, DisableKeepAlives: true}}
}

// --- install ---------------------------------------------------------------

type InstallRequest struct {
	StoreID string            `json:"storeId"`
	Env     map[string]string `json:"env"`
	Folders map[string]Picked `json:"folders"`
	GPU     bool              `json:"gpu"`
	Net     string            `json:"net"`     // how it is reached: home, playit or forward
	Outside []string          `json:"outside"` // the ports reached from outside (none given: all)
}

var idRe = regexp.MustCompile(`[^a-z0-9-]+`)

// Install validates the answers, saves the app and starts installing it in the background.
func (m *Manager) Install(req InstallRequest, userID int64) (*Job, error) {
	sa, ok := m.cat.Get(req.StoreID)
	if !ok {
		return nil, errors.New("That app isn't in the store.")
	}
	env := map[string]string{}
	for _, f := range sa.Form {
		v := strings.TrimSpace(req.Env[f.EnvVariable])
		if f.Type == "random" {
			if v == "" {
				n := 32
				if f.Min != nil && *f.Min > 0 {
					n = *f.Min
				}
				v = core.RandomString(n)
				// Some apps want their key as so many random bytes, written in base64 or hex.
				if raw := make([]byte, n); f.Encoding == "base64" || f.Encoding == "hex" {
					_, _ = rand.Read(raw)
					if v = hex.EncodeToString(raw); f.Encoding == "base64" {
						v = base64.StdEncoding.EncodeToString(raw)
					}
				}
			}
		} else if v == "" && f.Default != nil {
			v = fmt.Sprint(f.Default)
		}
		if v == "" && f.Required {
			return nil, fmt.Errorf("Please fill in \"%s\".", f.Label)
		}
		if v != "" && f.Min != nil && len(v) < *f.Min && f.Type != "number" && f.Type != "boolean" {
			return nil, fmt.Errorf("\"%s\" needs at least %d characters.", f.Label, *f.Min)
		}
		if f.Max != nil && len(v) > *f.Max && f.Type != "number" && f.Type != "boolean" && f.Type != "random" { // a generated key's length counts its bytes
			return nil, fmt.Errorf("\"%s\" can be at most %d characters.", f.Label, *f.Max)
		}
		env[f.EnvVariable] = v
	}
	folders := map[string]Picked{}
	for _, need := range sa.Folders {
		p, ok := req.Folders[need.Key]
		if !ok || p.Root == "" {
			p = Picked{Root: "local", Path: "/" + sa.ID}
			if sa.Catalog == "casaos" { // these can ask for several folders; each gets its own
				p.Path += "/" + strings.Trim(filepath.Base(need.Key), "/")
			}
		}
		if _, err := m.st.Resolve(p.Root, p.Path); err != nil {
			return nil, err
		}
		if !m.st.RootConnected(p.Root) {
			return nil, errors.New("That NAS share isn't connected right now.")
		}
		folders[need.Key] = p
	}
	id := idRe.ReplaceAllString(strings.ToLower(sa.ID), "-")
	if _, err := m.Get(id); err == nil {
		for i := 2; ; i++ {
			if _, err := m.Get(fmt.Sprintf("%s-%d", id, i)); err != nil {
				id = fmt.Sprintf("%s-%d", id, i)
				break
			}
		}
	}
	switch req.Net {
	case "", NetHome, NetPlayit, NetForward:
	default:
		return nil, errors.New("Choose how people reach the app.")
	}
	var port int
	switch {
	case sa.fixedPort > 0:
		if port = sa.fixedPort; m.portTaken(port, id) {
			return nil, fmt.Errorf("%s uses port %d for its page, which is already the page of another app.", sa.Name, port)
		}
	case func() bool { _, ok := readCustom(sa.dir); return ok }():
		// a CasaOS app runs its compose file as written, ports and all
		cfg, _ := readCustom(sa.dir)
		if b, err := os.ReadFile(filepath.Join(sa.dir, "docker-compose.yml")); err == nil {
			port = customPagePort(string(b), cfg.Custom.Page)
		}
	case sa.catPort > 0 && !m.portTaken(sa.catPort, id) && portFree(sa.catPort, "tcp") && hostPorts()[fmt.Sprintf("%d/tcp", sa.catPort)] == "":
		port = sa.catPort // the port its catalog gives it, as Runtipi would
	default:
		var err error
		if port, err = m.freePort(); err != nil {
			return nil, err
		}
	}
	settings, _ := json.Marshal(AppSettings{Env: env, GPU: req.GPU, Desired: "running", Net: req.Net, Outside: req.Outside})
	fj, _ := json.Marshal(folders)
	if _, err := m.c.DB.Exec(`INSERT INTO apps(id,store_id,catalog,name,port,state,settings,folders,installed_by,created) VALUES(?,?,?,?,?,?,?,?,?,?)`,
		id, sa.ID, sa.Catalog, sa.Name, port, "installing", string(settings), string(fj), userID, time.Now().Unix()); err != nil {
		return nil, err
	}
	job := &Job{ID: core.RandomHex(8), AppID: id}
	m.mu.Lock()
	m.jobs[job.ID] = job
	m.mu.Unlock()
	go m.runInstall(job, id)
	return job, nil
}

func (m *Manager) freePort() (int, error) {
	used := map[int]bool{}
	rows, err := m.c.DB.Query(`SELECT port FROM apps`)
	if err == nil {
		for rows.Next() {
			var p int
			_ = rows.Scan(&p)
			used[p] = true
		}
		rows.Close()
	}
	for p := 20000; p < 30000; p++ {
		if used[p] {
			continue
		}
		l, err := net.Listen("tcp", fmt.Sprintf(":%d", p))
		if err != nil {
			continue
		}
		l.Close()
		return p, nil
	}
	return 0, errors.New("No free port found.")
}

func (m *Manager) runInstall(job *Job, id string) {
	fail := func(err error) {
		job.log("✗ " + err.Error())
		job.mu.Lock()
		job.Error, job.Done = err.Error(), true
		job.mu.Unlock()
		m.setState(id, "failed")
		m.c.Log("system", "install failed", id, id, false, err.Error())
	}
	job.step("Preparing")
	// a fresh install never inherits an older copy left in the app's folder
	_ = os.RemoveAll(m.recipeDir(id))
	_ = os.RemoveAll(m.undoDir(id))
	// an app of your own brings its recipe with it
	if staged := filepath.Join(m.appDir(id), "recipe.new"); dirExists(staged) {
		_ = os.Rename(staged, m.recipeDir(id))
	}
	if a, _ := m.Get(id); a != nil && a.NetOf() == NetPlayit {
		job.step("Making its playit tunnels")
	}
	if err := m.writeCompose(id, true); err != nil {
		fail(err)
		return
	}
	// playit hands out the tunnels' addresses after a moment; the app is told its
	// address, so it starts once it is known
	if a, _ := m.Get(id); a != nil && a.NetOf() == NetPlayit {
		if !m.addressKnown(a) {
			job.step("Waiting for playit to give it an address")
		}
		for end := time.Now().Add(2 * time.Minute); time.Now().Before(end) && !m.addressKnown(a); time.Sleep(3 * time.Second) {
		}
		if !m.addressKnown(a) {
			fail(errors.New("playit made the tunnels but hasn't given them an address yet. Check playit.gg, then try again."))
			return
		}
		if err := m.writeCompose(id, false); err != nil {
			fail(err)
			return
		}
	}
	job.step("Downloading")
	// like "docker compose up" does: download what can be downloaded; a part
	// that can't be is built from its source code, when the file says how
	if err := m.compose(id, job, "pull", "--ignore-pull-failures"); err != nil {
		if err2 := m.compose(id, job, "pull"); err2 != nil {
			// Offline, or the download site says "too many downloads": carry on
			// when every part of the app is on this computer already, or can be
			// built from its source code.
			if !m.imagesPresent(id) && !m.buildable(id) {
				fail(errors.New("Couldn't download the app. Check that this computer is online. The details below say what Docker answered."))
				return
			}
			job.log("Couldn't download every part; using what is on this computer, or building it.")
		}
	}
	job.step("Starting")
	if err := m.compose(id, job, "up", "-d"); err != nil {
		why := "The app didn't start. See the details below."
		if a, _ := m.Get(id); a != nil {
			if p := startProblem(a.Name, job.Lines); !strings.HasPrefix(p, "The app didn't start") {
				why = p
			}
		}
		fail(errors.New(why))
		return
	}
	a, _ := m.Get(id)
	if a != nil && a.NetOf() == NetForward {
		job.step("Asking your router to forward its ports")
		m.Forward(a)
	}
	if a != nil && !a.NoGUI {
		// only to tell you how it went: ZeroOS doesn't stop or change the app
		job.step("Waiting for its page")
		switch m.waitUp(a, 2*time.Minute) {
		case upCrashing:
			_ = m.compose(id, job, "logs", "--no-color", "--tail", "20")
			job.log("Part of it keeps stopping right after it starts. The lines above are what it printed. ZeroOS leaves it as it is, the way Docker runs it.")
		case upSlow:
			job.log("Its page doesn't answer yet. Some apps take a while the first time.")
		}
	}
	if m.hasHook(id, "setup") {
		job.step("Setting it up")
		if err := m.hook(id, "setup", job); err != nil {
			fail(errors.New("Setting the app up didn't finish. See the details below."))
			return
		}
	}
	m.setState(id, "running")
	job.step("Done")
	job.mu.Lock()
	job.Done = true
	job.mu.Unlock()
}

// projectDir is the folder an app of your own runs in: where the folders its
// compose file writes as ./something are.
func (m *Manager) projectDir(id string) string { return filepath.Join(m.appDir(id), "data", "files") }

// ownFile is ZeroOS's small file next to an app's own compose file.
func (m *Manager) ownFile(id string) string { return filepath.Join(m.appDir(id), "zeroos.yml") }

// composeCmd runs docker compose without ZeroOS's own environment: compose
// lets the environment it is run in win over the app's settings, so only what
// Docker itself needs is passed on. The app's settings come from its .env files.
func composeCmd(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Env = []string{}
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if k == "PATH" || k == "HOME" || strings.HasPrefix(k, "DOCKER_") || k == "XDG_RUNTIME_DIR" || strings.HasSuffix(k, "_PROXY") || strings.HasSuffix(k, "_proxy") || k == "SSL_CERT_FILE" {
			cmd.Env = append(cmd.Env, kv)
		}
	}
	return cmd
}

// composeArgs are the compose files and folder an app runs from.
func (m *Manager) composeArgs(id string) []string {
	dir := m.appDir(id)
	if _, err := os.Stat(m.ownFile(id)); err == nil {
		proj := m.projectDir(id)
		args := []string{"compose", "-p", project(id), "--project-directory", proj, "-f", filepath.Join(dir, "docker-compose.yml"), "-f", m.ownFile(id)}
		if _, err := os.Stat(filepath.Join(proj, ".env")); err == nil {
			args = append(args, "--env-file", filepath.Join(proj, ".env")) // the project's own, as compose would read it
		}
		return append(args, "--env-file", filepath.Join(dir, ".env"))
	}
	return []string{"compose", "-p", project(id), "--project-directory", dir, "-f", filepath.Join(dir, "docker-compose.yml")}
}

// writeCompose (re)writes what an installed app runs from: its compose file,
// ZeroOS's additions and the settings it is given.
func (m *Manager) writeCompose(id string, firstTime bool) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	// The app runs from its own copy of the catalog entry, so it stays on its
	// version until it is updated.
	if err := m.ensureRecipe(a); err != nil {
		return err
	}
	plan, err := loadCompose(m.recipeDir(id))
	if err != nil {
		return err
	}
	dir := m.appDir(id)
	dataDir := filepath.Join(dir, "data")
	shared := filepath.Join(m.c.Cfg.DataDir, "shared")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	_ = os.MkdirAll(shared, 0o755)
	in := buildInput{AppID: id, DataDir: dataDir, SharedDir: shared, Port: a.Port, Folders: map[string]string{}, UsesNAS: len(a.NASRoots()) > 0, GPU: a.Settings.GPU, RenderGID: renderGID()}
	if cfg, ok := readCustom(m.recipeDir(id)); ok {
		in.Custom = &cfg.Custom
	}
	in.LAN = m.lanFor(a, plan.lanService(in) != "" && !a.Settings.NoLAN)
	for key, p := range a.Folders {
		real, err := m.st.Resolve(p.Root, p.Path)
		if err != nil {
			return err
		}
		if m.st.RootConnected(p.Root) {
			if err := os.MkdirAll(real, 0o775); err == nil && in.Custom == nil {
				_ = os.Chown(real, storage.AppUID, storage.AppGID)
			}
		}
		in.Folders[key] = real
	}
	// Starting files that come with the catalog app (Runtipi's "data" folder).
	if firstTime && in.Custom == nil {
		if sa, ok := m.cat.Get(a.StoreID); ok {
			// They belong where the app's compose file calls "${APP_DATA_DIR}/data".
			if src := filepath.Join(sa.dir, "data"); dirExists(src) {
				_ = copyTree(src, filepath.Join(dataDir, "data"))
			}
		}
	}
	// Store apps expect their folders to belong to user 1000. An app of your
	// own gets them as Docker itself would make them.
	own := in.Custom != nil
	for _, d := range plan.dirsToCreate(in) {
		if err := os.MkdirAll(d, 0o755); err == nil && firstTime && !own {
			_ = os.Chown(d, storage.AppUID, storage.AppGID)
		} else if err == nil && firstTime && in.Custom.Casa && strings.HasPrefix(d, dataDir+"/") {
			// CasaOS apps count on their own folders being writable by whatever
			// user the app runs as, the way CasaOS makes them.
			_ = os.Chmod(d, 0o777)
		}
	}
	if firstTime && !own {
		_ = chownTree(dataDir, storage.AppUID, storage.AppGID)
	}

	// Which ports go on this mini PC, and how the app is reached from outside.
	ports := m.markPorts(a, plan, in)
	in.Off, ports, err = m.planHost(a, ports)
	if err != nil {
		return err
	}
	a.Settings.Off = nil
	for k := range in.Off {
		a.Settings.Off = append(a.Settings.Off, k)
	}
	sort.Strings(a.Settings.Off)
	tunnels := map[string]string{}
	if a.NetOf() == NetPlayit {
		var want []TunnelWant
		ports, in.Extra, want = m.tunnelPorts(a, ports)
		if m.Tunnels != nil {
			if tunnels, err = m.Tunnels.Ensure(a, want); err != nil {
				m.saveSettings(a)
				return err
			}
		}
	} else {
		a.Settings.TunnelPorts = nil
		if m.Tunnels != nil && !firstTime {
			m.Tunnels.Drop(a.ID)
		}
	}
	if a.NetOf() == NetForward && a.Settings.Forward == nil {
		// the home's address on the internet, for telling the app; the router is
		// asked once the app runs, from its own address
		a.Settings.Forward = &Forwarding{Way: "", Public: PublicIP(), Ports: forwardTargets(a, ports)}
	}
	if a.NetOf() != NetForward {
		a.Settings.Forward = nil
	}
	ports = m.reach(a, ports, tunnels)
	addr := addressOf(a, ports)
	m.saveSettings(a)
	vals := m.envVals(a, dataDir, shared, addr, ports)
	if firstTime && !own {
		fillTemplates(filepath.Join(dataDir, "data"), vals)
	}
	if own {
		in.Tell = tellEnv(plan, a.Settings.Tell, addr)
	}
	yml, err := plan.Build(in)
	if err != nil {
		return err
	}
	if own {
		// the compose file exactly as written, run from the app's own folder
		src, err := os.ReadFile(filepath.Join(m.recipeDir(id), "docker-compose.yml"))
		if err != nil {
			return err
		}
		if err := os.MkdirAll(m.projectDir(id), 0o755); err != nil {
			return err
		}
		if err := writeProjectFiles(m.recipeDir(id), m.projectDir(id)); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, "docker-compose.yml"), src, 0o644); err != nil {
			return err
		}
		header := "# Written by ZeroOS: what it adds to the app's own compose file. Replaced when the app's settings change.\n"
		if err := os.WriteFile(m.ownFile(id), append([]byte(header), yml...), 0o644); err != nil {
			return err
		}
	} else {
		_ = os.Remove(m.ownFile(id))
		header := "# Written by ZeroOS. Changes here are replaced when the app's settings change.\n"
		if err := os.WriteFile(filepath.Join(dir, "docker-compose.yml"), append([]byte(header), yml...), 0o644); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(dir, ".env"), []byte(envText(vals)), 0o600)
}

// tellEnv gives the settings chosen in the compose file the app's address.
func tellEnv(plan *composePlan, tell []string, addr Address) map[string]map[string]string {
	out := map[string]map[string]string{}
	services, _ := plan.yamlDoc["services"].(map[string]any)
	for _, t := range tell {
		svc, key, ok := strings.Cut(t, "/")
		if !ok {
			continue
		}
		sm, _ := services[svc].(map[string]any)
		old, found := envValue(sm["environment"], key)
		if !found || addr.Host == "" {
			continue
		}
		if out[svc] == nil {
			out[svc] = map[string]string{}
		}
		out[svc][key] = tellValue(old, addr)
	}
	return out
}

// envValue reads one setting of a part's "environment", list or map.
func envValue(env any, key string) (string, bool) {
	switch e := env.(type) {
	case map[string]any:
		v, ok := e[key]
		if !ok {
			return "", false
		}
		if v == nil {
			return "", true
		}
		return fmt.Sprint(v), true
	case []any:
		for _, x := range e {
			k, v, _ := strings.Cut(fmt.Sprint(x), "=")
			if k == key {
				return v, true
			}
		}
	}
	return "", false
}

// fillTemplates writes each "name.template" file out as "name", with every
// {{VALUE}} in it replaced by the app's setting of that name (how Runtipi
// catalog apps ship config files that need a generated password in them).
func fillTemplates(root string, vals map[string]string) {
	_ = filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || !strings.HasSuffix(p, ".template") {
			return nil
		}
		target := strings.TrimSuffix(p, ".template")
		if _, err := os.Stat(target); err == nil {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		out := templateVar.ReplaceAllStringFunc(string(b), func(s string) string {
			return vals[templateVar.FindStringSubmatch(s)[1]]
		})
		_ = os.WriteFile(target, []byte(out), info.Mode().Perm())
		return nil
	})
}

var templateVar = regexp.MustCompile(`\{\{\s*([A-Za-z0-9_]+)\s*\}\}`)

func envText(vals map[string]string) string {
	keys := make([]string, 0, len(vals))
	for k := range vals {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		// single quotes: compose takes the value literally, so passwords with $ are safe
		fmt.Fprintf(&b, "%s='%s'\n", k, strings.ReplaceAll(vals[k], "'", ""))
	}
	return b.String()
}

// envVals are the values an app's compose file can use, its address among them.
func (m *Manager) envVals(a *App, dataDir, shared string, addr Address, ports []AppPort) map[string]string {
	ip := hostIP()
	domain, host, proto := fmt.Sprintf("%s:%d", ip, a.Port), ip, "http"
	if addr.Host != "" {
		host, domain = addr.Host, addr.Host
		if addr.Port > 0 {
			domain = net.JoinHostPort(addr.Host, strconv.Itoa(addr.Port))
		}
		if strings.HasPrefix(addr.URL, "https://") {
			proto = "https"
			if addr.Port == 443 {
				domain = addr.Host
			}
		}
	}
	exposed := "false"
	if a.NetOf() != NetHome {
		exposed = "true"
	}
	vals := map[string]string{
		"TZ": hostTZ(), "APP_ID": a.ID, "APP_PORT": strconv.Itoa(a.Port), "APP_DATA_DIR": dataDir,
		"ROOT_FOLDER_HOST": shared, "APP_DOMAIN": domain, "LOCAL_DOMAIN": host,
		"APP_PROTOCOL": proto, "APP_EXPOSED": exposed, "APP_HOST": host, "INTERNAL_IP": ip,
		"NETWORK_INTERFACE": defaultIface(), "TIPI_UID": "1000", "TIPI_GID": "1000", "UID": "1000", "GID": "1000",
		"PUID": "1000", "PGID": "1000", "TIPI_VERSION": "4.5.0", "HOST_NAME": hostName(), "HOSTNAME": hostName(),
	}
	for k, v := range addressVars(addr, ports) {
		vals[k] = v
	}
	for k, v := range a.Settings.Env {
		// answers can be the app's address itself, filled in now
		switch v {
		case AddrToken:
			v = addr.URL
		case HostToken:
			v = tellValue("", addr)
		}
		vals[k] = v
	}
	return vals
}

// The answer to a setting can be the app's address, filled in by ZeroOS.
const (
	AddrToken = "{{zeroos.address}}" // its whole web address
	HostToken = "{{zeroos.host}}"    // just its name or address (and port)
)

// imagesPresent tells whether Docker already has every image the app uses.
func (m *Manager) imagesPresent(id string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := composeCmd(ctx, append(m.composeArgs(id), "config", "--images")...).Output()
	if err != nil {
		return false
	}
	images := strings.Fields(string(out))
	if len(images) == 0 {
		return false
	}
	for _, img := range images {
		if exec.CommandContext(ctx, "docker", "image", "inspect", img).Run() != nil {
			return false
		}
	}
	return true
}

// compose runs docker compose for one app, streaming output into the job.
func (m *Manager) compose(id string, job *Job, args ...string) error {
	full := append(m.composeArgs(id), args...)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	cmd := composeCmd(ctx, full...)
	pr, pw := io.Pipe()
	cmd.Stdout, cmd.Stderr = pw, pw
	done := make(chan struct{})
	go func() {
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line != "" && job != nil {
				job.log(line)
			}
		}
		close(done)
	}()
	err := cmd.Run()
	pw.Close()
	<-done
	return err
}

func waitHTTP(url string, max time.Duration) bool {
	client := probeClient(5 * time.Second)
	end := time.Now().Add(max)
	for time.Now().Before(end) {
		resp, err := client.Get(url)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode < 500 {
				return true
			}
		}
		time.Sleep(2 * time.Second)
	}
	return false
}

const (
	upOK = iota
	upSlow
	upCrashing
)

// addressKnown tells whether every playit tunnel of the app has its address.
func (m *Manager) addressKnown(a *App) bool {
	if m.Tunnels == nil {
		return true
	}
	addrs := m.Tunnels.Addresses(a.ID)
	if len(addrs) == 0 {
		return false
	}
	for _, v := range addrs {
		if v == "" {
			return false
		}
	}
	return true
}

// buildable tells whether every part of the app that isn't on this computer can be built from source.
func (m *Manager) buildable(id string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := composeCmd(ctx, append(m.composeArgs(id), "config", "--format", "json")...).Output()
	if err != nil {
		return false
	}
	var doc struct {
		Services map[string]struct {
			Image string `json:"image"`
			Build any    `json:"build"`
		} `json:"services"`
	}
	if json.Unmarshal(out, &doc) != nil {
		return false
	}
	for _, s := range doc.Services {
		if s.Build != nil {
			continue
		}
		if exec.CommandContext(ctx, "docker", "image", "inspect", s.Image).Run() != nil {
			return false
		}
	}
	return true
}

// waitUp waits for a newly installed app's page. An app whose parts keep
// stopping for a minute and a half on end isn't starting up, it is broken;
// one that just takes long is left to finish on its own.
func (m *Manager) waitUp(a *App, max time.Duration) int {
	end, broken := time.Now().Add(max), 0
	for time.Now().Before(end) {
		if waitHTTP(m.localURL(a), time.Second) {
			return upOK
		}
		m.CheckScheme(a)
		if b, total := brokenParts(a.ID); total > 0 && b > 0 {
			if broken++; broken >= 30 {
				return upCrashing
			}
		} else {
			broken = 0
		}
		time.Sleep(2 * time.Second)
	}
	return upSlow
}

// --- lifecycle -------------------------------------------------------------

func (m *Manager) lock(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busy[id] {
		return false
	}
	m.busy[id] = true
	return true
}

func (m *Manager) unlock(id string) {
	m.mu.Lock()
	delete(m.busy, id)
	m.mu.Unlock()
}

var ErrBusy = errors.New("The app is busy with something else. Try again in a moment.")

func (m *Manager) Start(id string) error {
	if !m.lock(id) {
		return ErrBusy
	}
	defer m.unlock(id)
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	a.Settings.Desired = "running"
	m.saveSettings(a)
	for _, r := range a.NASRoots() {
		if !m.st.RootConnected(r) {
			m.setState(id, "waiting")
			return nil
		}
	}
	if err := m.writeCompose(id, false); err != nil {
		return err
	}
	out := &Job{}
	if err := m.compose(id, out, "up", "-d", "--remove-orphans"); err != nil {
		return errors.New(startProblem(a.Name, out.Lines))
	}
	m.setState(id, "running")
	if a, _ := m.Get(id); a != nil && a.NetOf() == NetForward {
		go m.Forward(a)
	}
	return nil
}

var portInUse = regexp.MustCompile(`(?i)(?:bind for|host port for|listen \w+) [^ ]*?:(\d+)[^\n]*(?:already allocated|already in use)|(?:already allocated|already in use)[^\n]*?:(\d+)`)

// startProblem turns Docker's words for a failed start into something a
// person can act on. Two apps wanting the same port is the common one.
func startProblem(name string, lines []string) string {
	text := strings.Join(lines, "\n")
	if m := portInUse.FindStringSubmatch(text); m != nil {
		port := m[1]
		if port == "" {
			port = m[2]
		}
		return fmt.Sprintf("%s couldn't start: port %s is already used by another app on this mini PC. Stop that app, start %s, then start the other one again.", name, port, name)
	}
	if strings.Contains(strings.ToLower(text), "already in use") || strings.Contains(strings.ToLower(text), "already allocated") {
		return name + " couldn't start: a port it needs is already used by another app on this mini PC."
	}
	return "The app didn't start. Check its log."
}

func (m *Manager) Stop(id string) error {
	if !m.lock(id) {
		return ErrBusy
	}
	defer m.unlock(id)
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	a.Settings.Desired = "stopped"
	m.saveSettings(a)
	if err := m.compose(id, nil, "stop"); err != nil {
		return errors.New("Couldn't stop the app.")
	}
	_ = m.hook(id, "stop", nil)
	m.setState(id, "stopped")
	return nil
}

func (m *Manager) Restart(id string) error {
	if err := m.Stop(id); err != nil {
		return err
	}
	return m.Start(id)
}

// SetGPU turns the graphics-chip option on or off and recreates the app.
func (m *Manager) SetGPU(id string, on bool) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	if on && !dirExists("/dev/dri") {
		return errors.New("This computer has no graphics chip that apps can use.")
	}
	a.Settings.GPU = on
	m.saveSettings(a)
	if a.Settings.Desired == "running" {
		return m.Start(id)
	}
	return m.writeCompose(id, false)
}

// SetLAN puts the app on the home network with its own address, or takes it off.
func (m *Manager) SetLAN(id string, on bool) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	a.Settings.NoLAN = !on
	m.saveSettings(a)
	if a.Settings.Desired == "running" {
		return m.Start(id)
	}
	return m.writeCompose(id, false)
}

// CanLAN tells whether the app has a part that can join the home network.
func (m *Manager) CanLAN(a *App) bool { return m.canLAN(a) }

// SetFolder changes one picked folder and recreates the app.
func (m *Manager) SetFolder(id, key string, p Picked) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	if _, ok := a.Folders[key]; !ok {
		return errors.New("This app doesn't have that folder.")
	}
	if _, err := m.st.Resolve(p.Root, p.Path); err != nil {
		return err
	}
	a.Folders[key] = p
	m.saveSettings(a)
	if a.Settings.Desired == "running" {
		return m.Start(id)
	}
	return m.writeCompose(id, false)
}

// Remove stops the app and deletes it; its own data is deleted too when asked.
// Folders on the NAS are never touched.
func (m *Manager) Remove(id string, deleteData bool) error {
	if !m.lock(id) {
		return ErrBusy
	}
	defer m.unlock(id)
	if _, err := m.Get(id); err != nil {
		return err
	}
	m.setState(id, "removing")
	_ = m.hook(id, "remove", nil)
	args := []string{"down", "--remove-orphans"}
	if deleteData {
		args = append(args, "--volumes")
	}
	if _, err := os.Stat(filepath.Join(m.appDir(id), "docker-compose.yml")); err == nil {
		if err := m.compose(id, nil, args...); err != nil {
			m.setState(id, "failed")
			return errors.New("Couldn't remove the app's containers.")
		}
	}
	m.dropKeptImages(id)
	if a, err := m.Get(id); err == nil {
		m.dropLAN(a, true)
	}
	if deleteData {
		_ = os.RemoveAll(m.appDir(id))
	}
	_, err := m.c.DB.Exec(`DELETE FROM apps WHERE id=?`, id)
	return err
}

// Logs returns the last lines of the app's output.
func (m *Manager) Logs(id string, lines int) (string, error) {
	if _, err := m.Get(id); err != nil {
		return "", err
	}
	full := append(m.composeArgs(id), "logs", "--no-color", "--tail", strconv.Itoa(lines))
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	out, err := composeCmd(ctx, full...).CombinedOutput()
	if err != nil && len(out) == 0 {
		return "", errors.New("Couldn't read the app's log.")
	}
	return string(out), nil
}

// --- live status -----------------------------------------------------------

type container struct {
	Labels string `json:"Labels"`
	State  string `json:"State"`
	Status string `json:"Status"`
	Name   string `json:"Names"`
}

// liveStates asks Docker for every ZeroOS container in one call.
func liveStates() map[string][]container {
	out := map[string][]container{}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, "docker", "ps", "-a", "--filter", "label=zeroos.app", "--format", "{{json .}}").Output()
	if err != nil {
		return nil
	}
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if line == "" {
			continue
		}
		var c container
		if json.Unmarshal([]byte(line), &c) != nil {
			continue
		}
		for _, l := range strings.Split(c.Labels, ",") {
			if strings.HasPrefix(l, "zeroos.app=") {
				id := strings.TrimPrefix(l, "zeroos.app=")
				out[id] = append(out[id], c)
			}
		}
	}
	return out
}

// Status fills in each app's live state.
func (m *Manager) Status(list []*App) {
	live := liveStates()
	for _, a := range list {
		switch a.State {
		case "installing", "removing", "failed", "waiting", "updating", backupState:
			if a.State == "waiting" {
				a.Problem = "Waiting for the NAS to come back. It starts by itself."
			}
			continue
		}
		if live == nil {
			continue
		}
		cs := live[a.ID]
		if len(cs) == 0 {
			a.State = "stopped"
			if a.Settings.Desired == "running" {
				a.State = "crashed"
				a.Problem = "The app isn't running. Try starting it."
			}
			continue
		}
		running, starting, exited := 0, 0, 0
		for _, c := range cs {
			switch {
			case c.State == "running" && strings.Contains(c.Status, "health: starting"):
				starting++
			case c.State == "running" && strings.Contains(c.Status, "unhealthy"):
				running++
			case c.State == "running":
				running++
			case c.State == "restarting":
				exited++
			default:
				exited++
			}
		}
		switch {
		case exited > 0 && a.Settings.Desired == "running":
			a.State = "crashed"
			a.Problem = "Part of the app stopped unexpectedly. Check its log or restart it."
		case exited > 0 && running == 0:
			a.State = "stopped"
		case starting > 0:
			a.State = "starting"
		default:
			a.State = "running"
		}
	}
}

// NASBack runs when NAS shares were connected again. Apps that use the NAS
// see a share only if it was there when they started, so the running ones that
// use it start again, and the ones waiting for it start. ZeroOS doesn't
// otherwise watch apps: Docker keeps them running by their restart rules.
func (m *Manager) NASBack() {
	list, err := m.List()
	if err != nil {
		return
	}
	live := liveStates()
	for _, a := range list {
		roots := a.NASRoots()
		if len(roots) == 0 || a.Settings.Desired != "running" {
			continue
		}
		ok := true
		for _, r := range roots {
			ok = ok && m.st.RootConnected(r)
		}
		running := false
		for _, c := range live[a.ID] {
			running = running || c.State == "running"
		}
		if !ok || (!running && a.State != "waiting") || !m.lock(a.ID) {
			continue
		}
		if a.State == "waiting" {
			if m.writeCompose(a.ID, false) == nil && m.compose(a.ID, nil, "up", "-d") == nil {
				m.setState(a.ID, "running")
				m.c.Log("system", "started (NAS back)", a.Name, a.ID, true, "")
			}
		} else if m.compose(a.ID, nil, "restart") == nil {
			m.c.Log("system", "restarted (NAS connected again)", a.Name, a.ID, true, "")
		}
		m.unlock(a.ID)
	}
}

// Frameable tells whether the app's page may be shown inside a ZeroOS window.
func (m *Manager) Frameable(a *App) bool {
	m.mu.Lock()
	v, ok := m.frame[a.ID]
	m.mu.Unlock()
	if ok {
		return v
	}
	client := probeClient(4 * time.Second)
	client.CheckRedirect = nil
	resp, err := client.Get(m.localURL(a))
	if err != nil {
		return true // can't tell yet; try the window
	}
	resp.Body.Close()
	xfo := strings.ToLower(resp.Header.Get("X-Frame-Options"))
	csp := strings.ToLower(resp.Header.Get("Content-Security-Policy"))
	ok = xfo == "" && !strings.Contains(csp, "frame-ancestors 'none'") && !strings.Contains(csp, "frame-ancestors 'self'")
	m.mu.Lock()
	m.frame[a.ID] = ok
	m.mu.Unlock()
	return ok
}

// --- small helpers ---------------------------------------------------------

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func copyTree(src, dst string) error {
	return filepath.Walk(src, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if _, err := os.Stat(target); err == nil {
			return nil // never overwrite the app's own files
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(target, b, info.Mode().Perm())
	})
}

func chownTree(root string, uid, gid int) error {
	return filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err == nil {
			_ = os.Lchown(p, uid, gid)
		}
		return nil
	})
}

func renderGID() int {
	b, err := os.ReadFile("/etc/group")
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) > 2 && f[0] == "render" {
			n, _ := strconv.Atoi(f[2])
			return n
		}
	}
	return 0
}

func hostTZ() string {
	if b, err := os.ReadFile("/etc/timezone"); err == nil {
		if s := strings.TrimSpace(string(b)); s != "" {
			return s
		}
	}
	if l, err := os.Readlink("/etc/localtime"); err == nil {
		if i := strings.Index(l, "zoneinfo/"); i >= 0 {
			return l[i+9:]
		}
	}
	return "UTC"
}

// hostName is this computer's name on the home network, where it answers as <name>.local.
func hostName() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "localhost"
	}
	return strings.ToLower(strings.SplitN(h, ".", 2)[0])
}

// hook runs a script that comes with one of ZeroOS's own apps, with the app's
// settings in its environment and its output in the install log.
func (m *Manager) hook(id, name string, job *Job) error {
	a, err := m.Get(id)
	if err != nil {
		return err
	}
	sa, _ := m.cat.Get(a.StoreID)
	script := m.cat.Hook(sa, name)
	if script == nil {
		return nil
	}
	dir := m.appDir(id)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-s")
	cmd.Dir = dir
	cmd.Stdin = strings.NewReader(string(script))
	cmd.Env = append(os.Environ(), "ZEROOS_APP_ID="+id, "ZEROOS_PROJECT="+project(id), "ZEROOS_APP_DIR="+dir,
		"APP_DATA_DIR="+filepath.Join(dir, "data"), "APP_PORT="+strconv.Itoa(a.Port), "HOST_NAME="+hostName(), "HOST_IP="+hostIP(), "TZ="+hostTZ())
	for k, v := range a.Settings.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	pr, pw := io.Pipe()
	cmd.Stdout, cmd.Stderr = pw, pw
	done := make(chan struct{})
	go func() {
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			if line := strings.TrimSpace(sc.Text()); line != "" && job != nil {
				job.log(line)
			}
		}
		close(done)
	}()
	err = cmd.Run()
	pw.Close()
	<-done
	return err
}

// hasHook tells whether an installed app comes with that script.
func (m *Manager) hasHook(id, name string) bool {
	a, err := m.Get(id)
	if err != nil {
		return false
	}
	sa, _ := m.cat.Get(a.StoreID)
	return m.cat.Hook(sa, name) != nil
}

// hostIP is this computer's address on the home network.
func hostIP() string {
	if h := findHome(); h.HostIP != nil { // the mini PC's address on the home network
		return h.HostIP.String()
	}
	conn, err := net.Dial("udp", "192.168.0.1:80")
	if err == nil {
		defer conn.Close()
		return conn.LocalAddr().(*net.UDPAddr).IP.String()
	}
	return "127.0.0.1"
}

func defaultIface() string {
	ip := hostIP()
	ifaces, _ := net.Interfaces()
	for _, ifc := range ifaces {
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			if strings.HasPrefix(a.String(), ip+"/") {
				return ifc.Name
			}
		}
	}
	return "eth0"
}

// HostIP is exported for the server.
func HostIP() string { return hostIP() }

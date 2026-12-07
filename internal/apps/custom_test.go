package apps

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const pastedCompose = `version: "3.8"
services:
  web:
    image: nginx:1.27
    container_name: mysite
    ports:
      - "8080:80"
      - "8443:443"
    labels:
      - "com.example.note=keep me"
    environment:
      - SITE_NAME=${SITE_NAME}
      - MODE=${MODE:-prod}
    volumes:
      - ./conf:/etc/nginx/conf.d
      - webdata:/usr/share/nginx/html
      - /mnt/photos:/photos:ro
      - /var/run/docker.sock:/var/run/docker.sock
    networks: [inner]
  db:
    image: postgres:16
    volumes:
      - dbdata:/var/lib/postgresql/data
    networks: [inner]
volumes:
  webdata:
  dbdata:
networks:
  inner:
`

func TestCheckCompose(t *testing.T) {
	c, _, err := CheckCompose(pastedCompose)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Services) != 2 || len(c.Ports) != 2 || c.Ports[0].Container != 80 || c.Ports[0].Published != "8080" {
		t.Errorf("services %v ports %+v", c.Services, c.Ports)
	}
	if len(c.Folders) != 1 || c.Folders[0].Key != "/mnt/photos" || c.Folders[0].Container != "/photos" {
		t.Errorf("only the folder for files is asked for: %+v", c.Folders)
	}
	if len(c.Vars) != 1 || c.Vars[0] != "SITE_NAME" {
		t.Errorf("only variables without a default are asked for: %v", c.Vars)
	}
	if len(c.Warnings) != 1 || !strings.Contains(c.Warnings[0], "Docker") {
		t.Errorf("warnings: %v", c.Warnings)
	}
	if err := checkPage(c, CustomPage{Kind: "port", Service: "web", Port: 80}); err != nil {
		t.Error(err)
	}
	if err := checkPage(c, CustomPage{Kind: "port", Service: "web", Port: 81}); err == nil {
		t.Error("a port that isn't in the file can't be the page")
	}
	for name, text := range map[string]string{
		"empty":    "  ",
		"not yaml": "services:\n  web:\n image: x",
		"nothing":  "volumes:\n  x:\n",
		"no image": "services:\n  web:\n    ports: [\"80:80\"]\n",
	} {
		if _, _, err := CheckCompose(text); err == nil {
			t.Errorf("%s: should be refused", name)
		}
	}
	// what Docker runs, ZeroOS runs: parts built from source, settings files
	for name, text := range map[string]string{
		"build":    "services:\n  web:\n    build: .\n",
		"env_file": "services:\n  web:\n    image: x\n    env_file: .env\n",
		"extends":  "services:\n  web:\n    extends:\n      file: common.yml\n      service: web\n",
	} {
		c, _, err := CheckCompose(text)
		if err != nil {
			t.Errorf("%s: refused: %v", name, err)
		}
		if name == "env_file" && (len(c.Files) != 1 || c.Files[0] != ".env") {
			t.Errorf("the settings file is asked for: %v", c.Files)
		}
	}
	// settings that hold the app's own address; not ones about its other parts
	c, _, _ = CheckCompose("services:\n  app:\n    image: x\n    environment:\n      BASE_URL: http://localhost:8080\n      DOMAIN: example.com\n      OLLAMA_URL: http://ollama:11434\n      COOKIE_SECURE: \"false\"\n      PUBLIC_URL: ${PUBLIC_URL}\n      LISTEN_ADDR: 0.0.0.0:8080\n  ollama:\n    image: ollama/ollama\n")
	var got []string
	for _, a := range c.Addr {
		got = append(got, a.Key)
	}
	if strings.Join(got, ",") != "BASE_URL,DOMAIN" {
		t.Errorf("address settings = %v", got)
	}
	if len(c.AddrVars) != 1 || c.AddrVars[0] != "PUBLIC_URL" {
		t.Errorf("address variables = %v", c.AddrVars)
	}
}

// An app of your own runs its compose file exactly as written; ZeroOS's own
// file next to it only adds.
func TestBuildCustom(t *testing.T) {
	dir := t.TempDir()
	req := CustomRequest{Name: "My site", Compose: pastedCompose, Page: CustomPage{Kind: "port", Service: "web", Port: 80}}
	if err := writeCustomRecipe(dir, "my-site", req); err != nil {
		t.Fatal(err)
	}
	cfg, ok := readCustom(dir)
	if !ok || cfg.NoGUI {
		t.Fatal("recipe not read back")
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "docker-compose.yml")); string(b) != pastedCompose {
		t.Fatal("the compose file isn't kept exactly as written")
	}
	plan, err := loadCompose(dir)
	if err != nil {
		t.Fatal(err)
	}
	in := buildInput{AppID: "my-site", DataDir: "/ssd/apps/my-site/data", Port: 8080, Custom: &cfg.Custom,
		Folders: map[string]string{"/mnt/photos": "/mnt/zeroos/Media/Photos"},
		LAN:     &LANLease{IP: "192.168.1.40", MAC: "02:00:00:00:00:01"}}
	yml, err := plan.Build(in)
	if err != nil {
		t.Fatal(err)
	}
	out := string(yml)
	for _, want := range []string{
		"zeroos.app: my-site",                            // its label on every part
		"/mnt/zeroos/Media/Photos:/photos:ro",            // the folder picked in place of the one written
		"device: /ssd/apps/my-site/data/volumes/webdata", // named volumes keep their files in the app's folder
		"ipv4_address: 192.168.1.40",                     // its own home address, for the part with the page
		"gw_priority: 1",                                 // its own network stays the one its ports are published on
	} {
		if !strings.Contains(out, want) {
			t.Errorf("ZeroOS's file lacks %q:\n%s", want, out)
		}
	}
	for _, not := range []string{"8080", "8443", "restart", "container_name", "image", "./conf", "docker.sock"} {
		if strings.Contains(out, not) {
			t.Errorf("ZeroOS's file changes %q, which stays as written:\n%s", not, out)
		}
	}
	if dirs := strings.Join(plan.dirsToCreate(in), " "); strings.Contains(dirs, "conf") {
		t.Errorf("folders written in the file are Docker's to make: %s", dirs)
	}
	// a port another app has on the mini PC stays on the app's own address only
	in.Off = map[string]bool{portKey("web", 8080, "tcp"): true}
	in.Extra = map[string][]string{"web": {"127.0.0.1:31000:80"}}
	yml, _ = plan.Build(in)
	out = string(yml)
	if !strings.Contains(out, "!override") || strings.Contains(out, "8080:80") || !strings.Contains(out, "8443:443") || !strings.Contains(out, "127.0.0.1:31000:80") {
		t.Errorf("ports:\n%s", out)
	}
}

// Runtipi's newer catalog entries are plain compose files with an "x-runtipi" part.
func TestBuildRuntipiYAML(t *testing.T) {
	dir := t.TempDir()
	yml := "services:\n  bazarr:\n    image: lscr.io/linuxserver/bazarr:1.6.2\n    ports:\n      - 9000:9000\n    volumes:\n      - ${APP_DATA_DIR}/data:/config\n    x-runtipi:\n      internal_port: 6767\n      is_main: true\n  db:\n    image: postgres:16\nx-runtipi:\n  schema_version: 2\n"
	if err := os.WriteFile(filepath.Join(dir, "docker-compose.yml"), []byte(yml), 0o644); err != nil {
		t.Fatal(err)
	}
	plan, err := loadCompose(dir)
	if err != nil {
		t.Fatal(err)
	}
	out, err := plan.Build(buildInput{AppID: "bazarr", DataDir: "/ssd/bazarr/data", Port: 20003})
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	if !strings.Contains(s, "20003:6767") || !strings.Contains(s, "9000:9000") || strings.Contains(s, "x-runtipi") {
		t.Fatalf("page port not published, or x-runtipi left in:\n%s", s)
	}
}

package apps

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMoveInto(t *testing.T) {
	d := t.TempDir()
	src, dst := filepath.Join(d, "apps/gm/pelican"), filepath.Join(d, "var/lib/pelican")
	_ = os.MkdirAll(filepath.Join(src, "volumes/abc"), 0o755)
	_ = os.WriteFile(filepath.Join(src, "volumes/abc/server.cfg"), []byte("x"), 0o644)
	if err := moveInto(src, dst); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dst, "volumes/abc/server.cfg")); string(b) != "x" {
		t.Fatal("files didn't move")
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatal("old folder left behind")
	}
	if err := moveInto(src, dst); err != nil { // already moved: nothing to do
		t.Fatal(err)
	}
}

func TestTellValue(t *testing.T) {
	addr := Address{URL: "http://192.168.1.40:8080", Host: "192.168.1.40", Port: 8080}
	for old, want := range map[string]string{
		"http://localhost:8080":   "http://192.168.1.40:8080",
		"https://example.com/app": "http://192.168.1.40:8080/app",
		"example.com":             "192.168.1.40:8080",
		"":                        "192.168.1.40:8080",
	} {
		if got := tellValue(old, addr); got != want {
			t.Errorf("tellValue(%q) = %q, want %q", old, got, want)
		}
	}
	pl := Address{URL: "http://abc.gl.joinmc.link:12345", Host: "abc.gl.joinmc.link", Port: 12345}
	if got := tellValue("http://localhost:8000", pl); got != "http://abc.gl.joinmc.link:12345" {
		t.Errorf("playit: %q", got)
	}
}

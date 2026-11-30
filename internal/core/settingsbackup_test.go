package core

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSettingsBackups(t *testing.T) {
	cfg := Config{DataDir: t.TempDir()}
	if _, err := SaveSettingsBackup(cfg, "nightly"); err == nil {
		t.Fatal("a backup without settings should fail")
	}
	c, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	_ = c.SetSetting("name", "first")
	b, err := SaveSettingsBackup(cfg, "nightly")
	if err != nil {
		t.Fatal(err)
	}
	if st, _ := os.Stat(cfg.SettingsBackupDir()); st.Mode().Perm() != 0o700 {
		t.Fatalf("backup folder is %v, want 0700", st.Mode().Perm())
	}
	_ = c.SetSetting("name", "second")
	c.DB.Close()

	if err := RestoreSettingsBackup(cfg, b); err != nil {
		t.Fatal(err)
	}
	c, err = Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if v := c.Setting("name"); v != "first" {
		t.Fatalf("restored setting = %q, want first", v)
	}
	c.DB.Close()

	// A nightly copy isn't made twice in a day.
	SettingsBackupIfDue(cfg)
	if n := len(SettingsBackups(cfg)); n != 1 {
		t.Fatalf("%d backups after SettingsBackupIfDue, want 1", n)
	}

	// Only the newest are kept, but never one a reset still points to.
	kept := filepath.Join(cfg.DataDir, "kept", "apps")
	_ = os.MkdirAll(kept, 0o755)
	r, _ := SaveSettingsBackup(cfg, "before reset")
	_ = r.SetKeptApps(kept)
	for i := 0; i < keepSettingsBackups+5; i++ {
		if _, err := SaveSettingsBackup(cfg, "before update"); err != nil {
			t.Fatal(err)
		}
	}
	list := SettingsBackups(cfg)
	if len(list) != keepSettingsBackups+1 {
		t.Fatalf("%d backups kept, want %d", len(list), keepSettingsBackups+1)
	}
	found := false
	for _, x := range list {
		if x.Reason == "before reset" {
			found = true
		}
		if x.Time > time.Now().Unix()+1 {
			t.Fatal("time in the future")
		}
	}
	if !found {
		t.Fatal("the reset's copy was pruned while its app folders still exist")
	}
}

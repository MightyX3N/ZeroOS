package core

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// Settings backups are copies of ZeroOS's own settings: the database (users,
// apps, NAS shares, sharing) and the key that unlocks the secrets in it. They
// stay on the SSD, next to the key, because the key must never sit on the NAS
// beside the secrets it protects. App data is backed up separately, to the NAS.

// SettingsBackup describes one saved copy.
type SettingsBackup struct {
	Name     string `json:"-"`        // folder name
	Dir      string `json:"-"`        // full path
	Time     int64  `json:"time"`     // when it was made
	Reason   string `json:"reason"`   // "nightly", "before update to 0.1.23", ...
	Version  string `json:"version"`  // ZeroOS version that made it
	KeptApps string `json:"keptApps"` // set by reset: where the apps' folders were moved
}

const keepSettingsBackups = 15

func (c Config) SettingsBackupDir() string { return filepath.Join(c.DataDir, "settings-backups") }

// SaveSettingsBackup copies the settings while ZeroOS may be running.
// VACUUM INTO writes a consistent copy even while the database is in use.
func SaveSettingsBackup(cfg Config, reason string) (*SettingsBackup, error) {
	src := filepath.Join(cfg.DataDir, "zeroos.db")
	if _, err := os.Stat(src); err != nil {
		return nil, errors.New("there are no settings to back up yet")
	}
	now := time.Now()
	name := now.Format("2006-01-02_15-04-05")
	dir := filepath.Join(cfg.SettingsBackupDir(), name)
	for i := 2; dirExists(dir); i++ {
		dir = filepath.Join(cfg.SettingsBackupDir(), fmt.Sprintf("%s_%d", name, i))
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	_ = os.Chmod(cfg.SettingsBackupDir(), 0o700)
	fail := func(err error) (*SettingsBackup, error) { _ = os.RemoveAll(dir); return nil, err }
	db, err := sql.Open("sqlite", "file:"+src+"?_pragma=busy_timeout(10000)")
	if err != nil {
		return fail(err)
	}
	_, err = db.Exec(`VACUUM INTO ?`, filepath.Join(dir, "zeroos.db"))
	db.Close()
	if err != nil {
		return fail(fmt.Errorf("copy the settings: %w", err))
	}
	if err := copyFile(filepath.Join(cfg.DataDir, "secret.key"), filepath.Join(dir, "secret.key"), 0o600); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fail(err)
	}
	b := &SettingsBackup{Name: filepath.Base(dir), Dir: dir, Time: now.Unix(), Reason: reason, Version: Version}
	if err := b.writeInfo(); err != nil {
		return fail(err)
	}
	pruneSettingsBackups(cfg)
	return b, nil
}

func (b *SettingsBackup) writeInfo() error {
	j, _ := json.MarshalIndent(b, "", "  ")
	return os.WriteFile(filepath.Join(b.Dir, "info.json"), j, 0o600)
}

// SetKeptApps records where a reset moved the apps' folders.
func (b *SettingsBackup) SetKeptApps(path string) error {
	b.KeptApps = path
	return b.writeInfo()
}

// SettingsBackups lists the saved copies, newest first.
func SettingsBackups(cfg Config) []*SettingsBackup {
	ents, _ := os.ReadDir(cfg.SettingsBackupDir())
	var out []*SettingsBackup
	for _, e := range ents {
		if !e.IsDir() {
			continue
		}
		dir := filepath.Join(cfg.SettingsBackupDir(), e.Name())
		raw, err := os.ReadFile(filepath.Join(dir, "info.json"))
		if err != nil {
			continue
		}
		var b SettingsBackup
		if json.Unmarshal(raw, &b) != nil {
			continue
		}
		if _, err := os.Stat(filepath.Join(dir, "zeroos.db")); err != nil {
			continue
		}
		b.Name, b.Dir = e.Name(), dir
		out = append(out, &b)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Time > out[j].Time })
	return out
}

// SettingsBackupIfDue makes the nightly copy when the last one is a day old.
func SettingsBackupIfDue(cfg Config) {
	for _, b := range SettingsBackups(cfg) {
		if b.Reason == "nightly" {
			if time.Since(time.Unix(b.Time, 0)) < 23*time.Hour {
				return
			}
			break
		}
	}
	_, _ = SaveSettingsBackup(cfg, "nightly")
}

// pruneSettingsBackups keeps the newest ones. A copy made by a reset is kept
// as long as the folders it points to exist, so a reset can always be undone.
func pruneSettingsBackups(cfg Config) {
	list := SettingsBackups(cfg)
	kept := 0
	for _, b := range list {
		if b.KeptApps != "" && dirExists(b.KeptApps) {
			continue
		}
		kept++
		if kept > keepSettingsBackups {
			_ = os.RemoveAll(b.Dir)
		}
	}
}

// RestoreSettingsBackup puts a copy back. ZeroOS must not be running.
func RestoreSettingsBackup(cfg Config, b *SettingsBackup) error {
	db := filepath.Join(cfg.DataDir, "zeroos.db")
	tmp := db + ".restore"
	if err := copyFile(filepath.Join(b.Dir, "zeroos.db"), tmp, 0o600); err != nil {
		return err
	}
	for _, f := range []string{db + "-wal", db + "-shm"} {
		if err := os.Remove(f); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := os.Rename(tmp, db); err != nil {
		return err
	}
	key := filepath.Join(b.Dir, "secret.key")
	if _, err := os.Stat(key); err == nil {
		if err := copyFile(key, filepath.Join(cfg.DataDir, "secret.key"), 0o600); err != nil {
			return err
		}
	}
	return nil
}

// Describe is the one-line description shown in lists.
func (b *SettingsBackup) Describe() string {
	return fmt.Sprintf("Settings from %s (%s)", time.Unix(b.Time, 0).Format("2 Jan 15:04"), b.Reason)
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func copyFile(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	out.Close()
	return os.Rename(tmp, dst)
}

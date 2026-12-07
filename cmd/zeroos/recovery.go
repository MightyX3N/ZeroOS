package main

// Recovery commands for when the web page can't help: going back to an
// earlier ZeroOS version or earlier settings, and starting over.

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/MightyX3N/zeroos/internal/core"
)

func versionsDir(cfg core.Config) string { return filepath.Join(cfg.DataDir, "versions") }

const keepVersions = 3

// keepCurrentVersion saves the running program so an update can be undone.
func keepCurrentVersion(cfg core.Config) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if core.Version == "dev" {
		return nil
	}
	if err := os.MkdirAll(versionsDir(cfg), 0o755); err != nil {
		return err
	}
	dst := filepath.Join(versionsDir(cfg), "zeroos-"+core.Version)
	if err := copyExec(self, dst); err != nil {
		return err
	}
	now := time.Now()
	_ = os.Chtimes(dst, now, now)
	// Keep the newest few.
	vs := savedVersions(cfg, "")
	for i, v := range vs {
		if i >= keepVersions {
			_ = os.Remove(v.path)
		}
	}
	return nil
}

type savedVersion struct {
	version string
	path    string
	when    time.Time
}

// savedVersions lists kept programs, newest first, leaving out skip.
func savedVersions(cfg core.Config, skip string) []savedVersion {
	ents, _ := os.ReadDir(versionsDir(cfg))
	var out []savedVersion
	for _, e := range ents {
		v := strings.TrimPrefix(e.Name(), "zeroos-")
		if e.IsDir() || !strings.HasPrefix(e.Name(), "zeroos-") || v == skip {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, savedVersion{v, filepath.Join(versionsDir(cfg), e.Name()), info.ModTime()})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].when.After(out[j].when) })
	return out
}

func copyExec(src, dst string) error {
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, b, 0o755); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

// --- helpers for running the service -----------------------------------------

func hasSystemd() bool {
	st, err := os.Stat("/run/systemd/system")
	return err == nil && st.IsDir()
}

func stopService() error {
	if !hasSystemd() {
		return nil
	}
	if out, err := exec.Command("systemctl", "stop", "zeroos").CombinedOutput(); err != nil {
		return fmt.Errorf("couldn't stop ZeroOS: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

// startService starts ZeroOS and waits until it answers.
func startService(cfg core.Config) error {
	if !hasSystemd() {
		fmt.Println("! This system has no systemd. Start ZeroOS with: zeroos serve")
		return nil
	}
	if out, err := exec.Command("systemctl", "restart", "zeroos").CombinedOutput(); err != nil {
		return fmt.Errorf("couldn't start ZeroOS: %s", strings.TrimSpace(string(out)))
	}
	for i := 0; i < 60; i++ {
		if _, err := getStatus(cfg); err == nil {
			return nil
		}
		time.Sleep(time.Second)
	}
	return errors.New("ZeroOS didn't start. See why with: journalctl -u zeroos -n 50")
}

func ask(prompt string) string {
	fmt.Print(prompt)
	line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	return strings.TrimSpace(line)
}

func hasFlag(args []string, f string) bool {
	for _, a := range args {
		if a == f {
			return true
		}
	}
	return false
}

// liveAppIDs lists the apps that have containers, from their zeroos.app label.
func liveAppIDs() []string {
	out, err := exec.Command("docker", "ps", "-a", "--filter", "label=zeroos.app", "--format", `{{.Label "zeroos.app"}}`).Output()
	if err != nil {
		return nil
	}
	seen := map[string]bool{}
	var ids []string
	for _, id := range strings.Fields(string(out)) {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids
}

// takeDownApp removes an app's containers. Its folder and data stay.
func takeDownApp(id string) error {
	out, err := exec.Command("docker", "compose", "-p", "zeroos-"+id, "down", "--remove-orphans").CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s: %s", id, strings.TrimSpace(string(out)))
	}
	return nil
}

func moveDirEntries(from, to string) (moved, skipped []string) {
	ents, _ := os.ReadDir(from)
	_ = os.MkdirAll(to, 0o755)
	for _, e := range ents {
		dst := filepath.Join(to, e.Name())
		if _, err := os.Stat(dst); err == nil {
			skipped = append(skipped, e.Name())
			continue
		}
		if err := os.Rename(filepath.Join(from, e.Name()), dst); err != nil {
			skipped = append(skipped, e.Name())
			continue
		}
		moved = append(moved, e.Name())
	}
	return
}

// --- zeroos revert -------------------------------------------------------------

const revertUsage = `Usage: sudo zeroos revert [--list] [number] [--yes]

Puts back an earlier ZeroOS version, or ZeroOS's settings as they were
at an earlier time. Without a number it shows the choices and asks.`

type revertChoice struct {
	label   string
	version *savedVersion
	backup  *core.SettingsBackup
}

func revertChoices(cfg core.Config) []revertChoice {
	var out []revertChoice
	for _, v := range savedVersions(cfg, core.Version) {
		v := v
		out = append(out, revertChoice{label: fmt.Sprintf("ZeroOS %s (kept %s)", v.version, v.when.Format("2 Jan 15:04")), version: &v})
	}
	for _, b := range core.SettingsBackups(cfg) {
		out = append(out, revertChoice{label: b.Describe(), backup: b})
	}
	return out
}

func revert(cfg core.Config, args []string) error {
	if hasFlag(args, "-h") || hasFlag(args, "--help") {
		fmt.Println(revertUsage)
		return nil
	}
	if os.Geteuid() != 0 {
		return errors.New("Run this with sudo.")
	}
	choices := revertChoices(cfg)
	if len(choices) == 0 {
		return errors.New("There's nothing to go back to yet. ZeroOS keeps the previous version after each update, and a copy of its settings every night.")
	}
	fmt.Printf("You're on ZeroOS %s. What do you want to put back?\n\n", core.Version)
	for i, c := range choices {
		fmt.Printf("  %2d  %s\n", i+1, c.label)
	}
	fmt.Println()
	if hasFlag(args, "--list") {
		return nil
	}
	pick := ""
	for _, a := range args {
		if !strings.HasPrefix(a, "-") {
			pick = a
		}
	}
	if pick == "" {
		pick = ask("Type a number (or just press Enter to cancel): ")
	}
	if pick == "" {
		fmt.Println("Nothing was changed.")
		return nil
	}
	n, err := strconv.Atoi(pick)
	if err != nil || n < 1 || n > len(choices) {
		return fmt.Errorf("%q isn't one of the numbers.", pick)
	}
	c := choices[n-1]
	if c.version != nil {
		fmt.Printf("ZeroOS %s will be put back in place of %s. Your apps and settings stay as they are, and keep running.\n", c.version.version, core.Version)
	} else {
		fmt.Printf("ZeroOS's settings (users, apps, NAS shares, sharing online) will be put back to %s.\n", time.Unix(c.backup.Time, 0).Format("2 Jan 15:04"))
		fmt.Println("Your current settings are saved first, so you can come back to them with this command.")
		if st, err := os.Stat(c.backup.KeptApps); c.backup.KeptApps != "" && err == nil && st.IsDir() {
			fmt.Println("This also undoes the reset: the apps' folders are moved back and the apps are started again.")
		} else {
			fmt.Println("App data isn't touched. Apps installed after that time are stopped (their data stays on the SSD).")
		}
	}
	if !hasFlag(args, "--yes") && !strings.EqualFold(ask("Go ahead? Type yes: "), "yes") {
		fmt.Println("Nothing was changed.")
		return nil
	}
	if c.version != nil {
		return revertVersion(cfg, c.version)
	}
	return revertSettings(cfg, c.backup)
}

func revertVersion(cfg core.Config, v *savedVersion) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	out, err := exec.Command(v.path, "version").Output()
	if err != nil || strings.TrimSpace(string(out)) == "" {
		return errors.New("That kept version doesn't run on this computer, so nothing was changed.")
	}
	if err := keepCurrentVersion(cfg); err != nil {
		return fmt.Errorf("couldn't keep the current version first: %w", err)
	}
	if err := copyExec(v.path, self+".new"); err != nil {
		return err
	}
	if err := os.Rename(self+".new", self); err != nil {
		return err
	}
	fmt.Println("✓ ZeroOS", v.version, "is back in place. Restarting ZeroOS (apps keep running)...")
	if err := startService(cfg); err != nil {
		return err
	}
	fmt.Println("✓ ZeroOS", v.version, "is running. To go forward again: sudo zeroos update")
	return nil
}

func revertSettings(cfg core.Config, b *core.SettingsBackup) error {
	if _, err := core.SaveSettingsBackup(cfg, "before going back to "+time.Unix(b.Time, 0).Format("2 Jan 15:04")); err != nil {
		fmt.Println("! The current settings couldn't be saved first:", err)
	}
	if err := stopService(); err != nil {
		return err
	}
	if err := core.RestoreSettingsBackup(cfg, b); err != nil {
		_ = startService(cfg)
		return fmt.Errorf("couldn't put the settings back, so ZeroOS was started as it was: %w", err)
	}
	fmt.Println("✓ Settings from", time.Unix(b.Time, 0).Format("2 Jan 15:04"), "are back")
	if st, err := os.Stat(b.KeptApps); b.KeptApps != "" && err == nil && st.IsDir() {
		moved, skipped := moveDirEntries(b.KeptApps, cfg.AppsDir())
		if len(moved) > 0 {
			fmt.Printf("✓ Moved %d app folders back\n", len(moved))
		}
		if len(skipped) > 0 {
			fmt.Printf("! These app folders weren't moved back, because a folder with the same name exists now: %s. They are still in %s\n", strings.Join(skipped, ", "), b.KeptApps)
		} else {
			_ = os.Remove(b.KeptApps)
			_ = os.Remove(filepath.Dir(b.KeptApps))
		}
	}
	// once, ZeroOS starts the apps of these settings that have no containers now
	_ = os.WriteFile(filepath.Join(cfg.DataDir, "start-apps"), nil, 0o600)
	fmt.Println("Starting ZeroOS...")
	if err := startService(cfg); err != nil {
		return err
	}
	// Apps that now have no place in the settings: stop them, keep their data.
	st, err := getStatus(cfg)
	if err == nil {
		known := map[string]bool{}
		for _, a := range st.Apps {
			known[a.ID] = true
		}
		for _, id := range liveAppIDs() {
			if known[id] {
				continue
			}
			if err := takeDownApp(id); err != nil {
				fmt.Println("! Couldn't stop", err)
				continue
			}
			fmt.Printf("✓ Stopped %s: it isn't in these settings. Its data is still in %s\n", id, filepath.Join(cfg.AppsDir(), id))
		}
	}
	fmt.Println("✓ Done. ZeroOS starts the apps that should be running by itself.")
	if err := webAddress(cfg); err == nil {
		fmt.Println("(Open one of the addresses above in a browser.)")
	}
	return nil
}

// --- zeroos reset --------------------------------------------------------------

const resetUsage = `Usage: sudo zeroos reset [--yes]

Starts ZeroOS over from the first-run setup when nothing else helps.
Removes the apps and all ZeroOS settings (users, NAS shares, sharing online).
Keeps the apps' data on the SSD and everything on the NAS, and saves the
settings first, so the reset can be undone with: sudo zeroos revert`

func resetCmd(cfg core.Config, args []string) error {
	if hasFlag(args, "-h") || hasFlag(args, "--help") {
		fmt.Println(resetUsage)
		return nil
	}
	if os.Geteuid() != 0 {
		return errors.New("Run this with sudo.")
	}
	stamp := time.Now().Format("2006-01-02_15-04-05")
	kept := filepath.Join(cfg.DataDir, "kept", "reset-"+stamp, "apps")
	fmt.Println(`This starts ZeroOS over from the first-run setup.

  Removed:  all apps (their containers), users, NAS shares in ZeroOS,
            sharing online, and every other ZeroOS setting
  Kept:     the apps' data, moved to ` + kept + `
            everything on your NAS, including app backups
            a copy of the settings, so this can be undone
  Not changed: tunnels on your playit.gg account (delete them there if you want)
`)
	if !hasFlag(args, "--yes") && ask("To go ahead, type reset: ") != "reset" {
		fmt.Println("Nothing was changed.")
		return nil
	}
	b, err := core.SaveSettingsBackup(cfg, "before reset")
	if err != nil {
		fmt.Println("! The settings couldn't be saved first:", err)
		if !hasFlag(args, "--yes") && ask("Reset anyway? Type reset: ") != "reset" {
			fmt.Println("Nothing was changed.")
			return nil
		}
	} else {
		fmt.Println("✓ Saved the settings")
	}
	if err := stopService(); err != nil {
		return err
	}
	fmt.Println("✓ Stopped ZeroOS")

	// Apps: take down their containers. Data stays.
	ids := liveAppIDs()
	ents, _ := os.ReadDir(cfg.AppsDir())
	for _, e := range ents {
		if _, err := os.Stat(filepath.Join(cfg.AppsDir(), e.Name(), "docker-compose.yml")); err == nil {
			ids = append(ids, e.Name())
		}
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		if err := takeDownApp(id); err != nil {
			fmt.Println("! Couldn't remove", err)
			continue
		}
		fmt.Println("✓ Removed app", id)
	}
	_ = exec.Command("docker", "rm", "-f", "zeroos-playit").Run()
	_ = exec.Command("docker", "network", "rm", "zeroos-lan").Run()

	// NAS shares: disconnect (nothing on the NAS is touched).
	if raw, err := os.ReadFile("/proc/mounts"); err == nil {
		for _, line := range strings.Split(string(raw), "\n") {
			f := strings.Fields(line)
			if len(f) > 1 && strings.HasPrefix(f[1], cfg.MountRoot+"/") {
				_ = exec.Command("umount", "-l", f[1]).Run()
			}
		}
	}
	fmt.Println("✓ Disconnected the NAS shares")

	// App data: moved aside, so a fresh install doesn't reuse it by surprise.
	if moved, skipped := moveDirEntries(cfg.AppsDir(), kept); len(moved)+len(skipped) > 0 {
		if b != nil {
			_ = b.SetKeptApps(kept)
		}
		fmt.Printf("✓ Moved %d app folders to %s\n", len(moved), kept)
		if len(skipped) > 0 {
			fmt.Println("! Couldn't move:", strings.Join(skipped, ", "))
		}
	} else {
		_ = os.RemoveAll(filepath.Dir(kept))
	}

	// Settings.
	db := filepath.Join(cfg.DataDir, "zeroos.db")
	for _, p := range []string{db, db + "-wal", db + "-shm",
		filepath.Join(cfg.DataDir, "secret.key"),
		filepath.Join(cfg.DataDir, "setup-code"),
		filepath.Join(cfg.DataDir, "tls-cert.pem"),
		filepath.Join(cfg.DataDir, "tls-key.pem"),
		filepath.Join(cfg.DataDir, "creds"),
		filepath.Join(cfg.DataDir, "playit")} {
		if err := os.RemoveAll(p); err != nil {
			fmt.Println("! Couldn't remove", p, err)
		}
	}
	fmt.Println("✓ Removed the settings")

	fmt.Println("Starting ZeroOS...")
	if err := startService(cfg); err != nil {
		return err
	}
	fmt.Println("\n✓ ZeroOS is reset. Open one of these in a browser to set it up again:")
	_ = webAddress(cfg)
	_ = setupCode(cfg)
	fmt.Println("\nChanged your mind? sudo zeroos revert, and pick \"before reset\".")
	return nil
}

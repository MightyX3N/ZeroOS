# ZeroOS

ZeroOS turns a mini PC running plain Debian into a friendly home server. You get a desktop in your browser where apps install with one click, keep their big files on your NAS, and can be shared online through [playit.gg](https://playit.gg) without touching your router.

It is not an operating system and not a NAS. It is one small program that runs on top of Debian and uses Docker underneath, so you never have to.

- **A desktop in the browser.** Apps are icons; they open in windows. On a phone it becomes a home screen.
- **A store that fills itself.** Apps come from the [Runtipi app store](https://github.com/runtipi/runtipi-appstore) and the [CasaOS app store](https://github.com/IceWhaleTech/CasaOS-AppStore), each app once. No ports, paths or YAML to fill in.
- **Updates you can undo.** An app stays on its version until you update it. An update first keeps a copy of the app's own data; a new version that doesn't start is put back by itself, and any update can be undone for a week. Apps published under a moving name like `:latest` are checked for newer builds too.
- **Verified apps.** Every week ZeroOS installs each Store app on a fresh machine and checks that it starts and its page answers ([the install test](.github/workflows/verify.yml)). The ones that pass carry a Verified badge.
- **Apps are devices on your home network.** Each app also gets its own address from your router, so phones, TVs and other devices at home find it the way they would find any device (Jellyfin's apps, casting, smart-home gear). Needs a network cable; switch it off in Settings › System.
- **Your own apps.** Paste a `docker-compose.yml` and it becomes an app like the ones from the Store. ZeroOS moves the page to a free port, keeps volumes in the app's folder, asks where other folders should be, and runs the rest as written.
- **Backups to your NAS.** Every night (or when you say so) each app's own data and settings are copied to a folder on the NAS. A backup can be put back into the app, with a week to undo that, or used to bring an app back after it was removed or the mini PC was set up again.
- **Apps that need setting up are set up for you.** A few apps come with ZeroOS itself (`internal/apps/builtin`), in the same format plus a readable `setup.sh`. Pterodactyl is the first: after install it has your account, this computer as its node, ports for servers and a working Wings.
- **Your NAS for big files.** Add an SMB share once, then pick folders with a folder picker. Each app's own data stays on the mini PC's SSD. If the NAS goes offline, apps that use it wait and start again by themselves.
- **Share online.** Link a playit.gg account and flip a switch per app, or share any port (for game servers).
- **Users and permissions.** Every action is a permission. Each person only sees the apps shared with them.

## Install

On Debian 13 (Debian 12, Ubuntu Server and Raspberry Pi OS 64-bit also work):

```sh
curl -fsSL https://raw.githubusercontent.com/MightyX3N/ZeroOS/main/install.sh | sudo bash
```

When it finishes it prints the web address and a setup code. Open the address on your phone or PC, type the code, and follow the setup.

Prefer to read it first?

```sh
curl -fsSL https://raw.githubusercontent.com/MightyX3N/ZeroOS/main/install.sh -o install.sh
less install.sh
sudo bash install.sh
```

### Manual install

These are the same steps the script does.

1. Install the small tools ZeroOS needs: `sudo apt install ca-certificates curl cifs-utils avahi-daemon`
2. Install Docker with the Compose plugin, following [Docker's guide for Debian](https://docs.docker.com/engine/install/debian/).
3. Download `zeroos-linux-amd64` (or `-arm64`) and `checksums.txt` from the [newest release](https://github.com/MightyX3N/ZeroOS/releases/latest), check it with `sha256sum -c`, and put it at `/usr/local/bin/zeroos` with `chmod 755`.
4. Create `/etc/systemd/system/zeroos.service` (its content is in step 5 of `install.sh`), then run `sudo systemctl enable --now zeroos`.
5. Get the address and code: `sudo zeroos web-address` and `sudo zeroos setup-code`.

## Command line

For when the web page can't be reached, or for a quick look over SSH. Run them with `sudo`.

| Command | Does |
| --- | --- |
| `zeroos status` | Web address, apps, NAS shares, playit |
| `zeroos apps` | List apps; `zeroos apps start\|stop\|restart\|logs <app>` |
| `zeroos reset-password <user>` | New password for a user, and turns off their two-step sign-in |
| `zeroos setup-code` | Show the setup code of a new install |
| `zeroos doctor` | Check Docker, NAS shares, playit and disk space, in plain words |
| `zeroos update` | Update ZeroOS to the newest release (apps keep running) |
| `zeroos revert` | Go back to an earlier ZeroOS version, or to ZeroOS's settings from an earlier time. Shows the choices and asks |
| `zeroos reset` | Start over from the first-run setup when nothing else helps. Keeps the apps' data and the NAS, and can be undone with `zeroos revert` |

## Where things are

| What | Where |
| --- | --- |
| ZeroOS's database and each app's own data | `/var/lib/zeroos` |
| NAS shares | mounted under `/mnt/zeroos` |
| The program | `/usr/local/bin/zeroos` |
| Copies of ZeroOS's settings (nightly, and before updates, reverts and resets) | `/var/lib/zeroos/settings-backups` |
| Earlier ZeroOS versions kept after updates | `/var/lib/zeroos/versions` |
| App data kept by a reset | `/var/lib/zeroos/kept` |

Settings can be changed with environment variables in the service file: `ZEROOS_LISTEN` (default `:80`), `ZEROOS_DATA`, `ZEROOS_MOUNTS`.

## Building from source

```sh
go build -o zeroos ./cmd/zeroos
go test ./...
```

The web UI in `web/static` is plain HTML, CSS and JavaScript and is built into the program.

## Thanks

- App catalogs: [runtipi/runtipi-appstore](https://github.com/runtipi/runtipi-appstore) (GPL-3.0) and [IceWhaleTech/CasaOS-AppStore](https://github.com/IceWhaleTech/CasaOS-AppStore) (Apache-2.0), both downloaded when ZeroOS runs, not shipped with it
- Pterodactyl: [panel](https://github.com/pterodactyl/panel) and [Wings](https://github.com/pterodactyl/wings) (MIT), run from their official images
- Tunnels: playit.gg's official agent, [playit-cloud/playit-agent](https://github.com/playit-cloud/playit-agent) (BSD-2-Clause)

## Licence

GPL-3.0. See [LICENSE](LICENSE).

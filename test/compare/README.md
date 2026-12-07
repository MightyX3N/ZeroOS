# ZeroOS against plain Docker

`compare.py` runs compose files twice on a test machine: with plain
`docker compose up -d` in a folder of their own, and as an app of your own in
ZeroOS. Then it compares every container: image, command, settings, ports,
folders, restart rule, networks, and whether it runs. The only differences
allowed are what ZeroOS adds on purpose: its label, the app's own address on the
home network, and named volumes keeping their files in the app's folder.

The compose files are the ones in `cases/` (gmAdmin, OpenHolyBible, an app that
starts containers itself like Wings, one with a settings file), plus as many
real apps from the CasaOS app store as `--casaos` asks for.

```sh
python3 test/compare/compare.py --base http://127.0.0.1 --password <owner password> --casaos 50 --out report.md
```

It starts and removes apps, and deletes unused Docker images after each
one, so run it on a test machine, not one with apps you use. Run it before
every release.

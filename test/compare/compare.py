#!/usr/bin/env python3
"""Runs compose files with plain Docker and through ZeroOS, and checks that
they come out the same: the same images, commands, settings, ports, folders,
restart rules, and the same parts running.

ZeroOS may add only its label, the app's own address on the home network
(an extra network), and keep named volumes' files in the app's folder.

  python3 test/compare/compare.py --base http://127.0.0.1 --user admin --password ... \
      [--cases test/compare/cases] [--casaos 50] [--only name,...] [--out report.md]

Run it on a test machine: it starts and removes apps, and deletes images
afterwards (unless --keep-images).
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error, http.cookiejar

CASAOS_COMMIT = "07178f6d2c2797bd93e4260ba72f3ee972b1041e"  # IceWhaleTech/CasaOS-AppStore (Apache-2.0)
# what ZeroOS fills in for every app; plain Docker gets the same from the shell
def host_tz():
    try:
        t = open("/etc/timezone").read().strip()
        if t:
            return t
    except OSError:
        pass
    l = os.path.realpath("/etc/localtime")
    return l.split("zoneinfo/", 1)[1] if "zoneinfo/" in l else "UTC"
GIVEN = {"TZ": host_tz(), "PUID": "1000", "PGID": "1000", "UID": "1000", "GID": "1000"}

def sh(*a, env=None, cwd=None, timeout=1800):
    r = subprocess.run(a, capture_output=True, text=True, env=env, cwd=cwd, timeout=timeout)
    return r.returncode, (r.stdout + r.stderr).strip()

class ZeroOS:
    def __init__(s, base, user, pw):
        s.base = base.rstrip("/")
        s.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()), urllib.request.ProxyHandler({}))
        s.call("POST", "/api/login", {"username": user, "password": pw})
    def call(s, m, path, data=None, ok=True):
        req = urllib.request.Request(s.base + path, method=m, data=json.dumps(data).encode() if data is not None else None, headers={"Content-Type": "application/json"})
        try:
            return json.loads(s.op.open(req, timeout=900).read() or b"{}")
        except urllib.error.HTTPError as e:
            body = json.loads(e.read() or b"{}")
            if ok: raise RuntimeError(body.get("error") or str(e))
            return body

def load_cases(args):
    cases = []
    for f in sorted(os.listdir(args.cases)):
        if f.endswith(".yml"):
            name = f[:-4]
            files = {}
            for g in os.listdir(args.cases):
                if g.startswith(name + ".") and g not in (f, name + ".probe"):
                    files[g[len(name) + 1:]] = open(os.path.join(args.cases, g)).read()
            probe = os.path.join(args.cases, name + ".probe")
            cases.append({"name": name, "compose": open(os.path.join(args.cases, f)).read(), "files": files,
                          "probe": open(probe).read() if os.path.exists(probe) else ""})
    if args.casaos:
        repo = tempfile.mkdtemp(prefix="zcompare-casaos-")
        for cmd in (["git", "init", "-q"], ["git", "fetch", "-q", "--depth", "1", "https://github.com/IceWhaleTech/CasaOS-AppStore", CASAOS_COMMIT], ["git", "checkout", "-q", "FETCH_HEAD"]):
            code, out = sh(*cmd, cwd=repo)
            if code:
                sys.exit("Couldn't get the CasaOS app store: " + out)
        picked = []
        for app in sorted(os.listdir(os.path.join(repo, "Apps"))):
            f = os.path.join(repo, "Apps", app, "docker-compose.yml")
            if not os.path.exists(f):
                continue
            m = re.match(r"(.*)", app)
            text = open(f).read()
            if "build:" in text or "network_mode: host" in text or "privileged: true" in text or "/dev/" in text or "nvidia" in text.lower():
                continue  # keep the test to apps that run anywhere
            picked.append({"name": "casa-" + m.group(1).lower(), "compose": text, "files": {}, "probe": ""})
        step = max(1, len(picked) // args.casaos)
        cases += picked[::step][:args.casaos]
    if args.only:
        want = set(args.only.split(","))
        cases = [c for c in cases if c["name"] in want]
    if args.skip:
        skip = set(args.skip.split(","))
        cases = [c for c in cases if c["name"] not in skip]
    return cases

def pull(case):
    """Downloads the images first, for both runs, so a busy download site can't make one of them fail."""
    d = tempfile.mkdtemp(prefix="zcompare-pull-")
    open(os.path.join(d, "docker-compose.yml"), "w").write(case["compose"])
    env = dict(os.environ, **GIVEN, **needed_vars(case["compose"]))
    out = ""
    for wait in (0, 30, 90):
        time.sleep(wait)
        code, out = sh("docker", "compose", "-p", "zc-pull", "pull", "--ignore-buildable", env=env, cwd=d)
        if code == 0:
            break
    shutil.rmtree(d, ignore_errors=True)
    return code == 0, out

def norm(project, projdir, c):
    """What a container looks like, without what differs by where it runs."""
    h, cfg = c["HostConfig"], c["Config"]
    def src(m):
        if m["Type"] == "volume":
            name = m.get("Name", "")
            return "volume:" + (name[len(project) + 1:] if name.startswith(project + "_") else "anonymous" if re.fullmatch(r"[0-9a-f]{64}", name) else name)
        s = m["Source"]
        return "./" + os.path.relpath(s, projdir) if s.startswith(projdir) else s
    ports = {k: sorted(b["HostPort"] for b in (v or [])) for k, v in (h.get("PortBindings") or {}).items()}
    nets = sorted(n[len(project) + 1:] if n.startswith(project + "_") else n for n in c["NetworkSettings"]["Networks"] if n != "zeroos-lan")
    st = c["State"]
    return {
        "service": cfg["Labels"].get("com.docker.compose.service"),
        "name": c["Name"].lstrip("/").replace(project, "<project>"),
        "image": cfg["Image"], "cmd": cfg.get("Cmd"), "entrypoint": cfg.get("Entrypoint"),
        "env": sorted(cfg.get("Env") or []), "user": cfg.get("User"), "workdir": cfg.get("WorkingDir"),
        "labels": {k: v for k, v in cfg["Labels"].items() if not k.startswith(("com.docker.compose", "zeroos.", "org.opencontainers"))},
        "mounts": sorted(f'{src(m)} -> {m["Destination"]}{"" if m["RW"] else " (ro)"}' for m in c["Mounts"]),
        "ports": ports, "restart": h["RestartPolicy"]["Name"], "privileged": h.get("Privileged"),
        "cap_add": sorted(h.get("CapAdd") or []), "devices": h.get("Devices"), "networks": nets,
        "running": st["Running"], "exit": None if st["Running"] else st["ExitCode"],
    }

def snapshot(project, projdir):
    _, ids = sh("docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + project)
    out = []
    for i in ids.split():
        _, j = sh("docker", "inspect", i)
        out.append(norm(project, projdir, json.loads(j)[0]))
    return sorted(out, key=lambda x: x["service"] or "")

def needed_vars(compose):
    names = set()
    for m in re.finditer(r"\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)", compose):
        n = m.group(1) or m.group(3)
        if n and not (m.group(2) and "-" in m.group(2)) and n not in GIVEN:
            names.add(n)
    return {n: "zcompare-" + n.lower() for n in sorted(names)}

def run_plain(case, settle):
    project = "zc-" + re.sub(r"[^a-z0-9-]", "-", case["name"])
    d = tempfile.mkdtemp(prefix="zcompare-")
    open(os.path.join(d, "docker-compose.yml"), "w").write(case["compose"])
    for n, t in case["files"].items():
        open(os.path.join(d, n), "w").write(t)
    env = dict(os.environ, **GIVEN, **needed_vars(case["compose"]))
    code, out = sh("docker", "compose", "-p", project, "up", "-d", env=env, cwd=d)
    time.sleep(settle)
    snap = snapshot(project, d)
    probe = sh("sh", "-c", case["probe"])[1] if case["probe"] else ""
    sh("docker", "compose", "-p", project, "down", "-v", "--remove-orphans", env=env, cwd=d)
    shutil.rmtree(d, ignore_errors=True)
    return code == 0, out, snap, probe

def page_of(z, compose):
    r = z.call("POST", "/api/custom/check", {"compose": compose}); chk = r.get("check", r)  # older ZeroOS answered with the check itself
    web = [p for p in chk["ports"] if p["proto"] == "tcp"]
    return chk, ({"kind": "port", "service": web[0]["service"], "port": web[0]["container"]} if web else {"kind": "none"})

def run_zeroos(z, case, settle, datadir):
    chk, page = page_of(z, case["compose"])
    env = needed_vars(case["compose"])
    env = {k: v for k, v in env.items() if k in chk["vars"]}
    files = {f: case["files"].get(f, "") for f in chk.get("files", [])}
    r = z.call("POST", "/api/custom", {"name": case["name"][:40], "compose": case["compose"], "page": page, "env": env, "files": files, "folders": {}, "net": "home", "tell": []}, ok=False)
    if "job" not in r:
        return False, r.get("error", ""), [], "", None
    for _ in range(1800):
        j = z.call("GET", "/api/jobs/" + r["job"])
        if j["done"]:
            break
        time.sleep(1)
    ok = not j.get("error")
    time.sleep(settle)
    project = "zeroos-" + r["appId"]
    snap = snapshot(project, os.path.join(datadir, "apps", r["appId"], "data", "files"))
    probe = sh("sh", "-c", case["probe"])[1] if case["probe"] else ""
    z.call("DELETE", f"/api/apps/{r['appId']}?data=1", ok=False)
    return ok, "\n".join(j["lines"][-15:]) + ("\n" + j["error"] if j.get("error") else ""), snap, probe, r["appId"]

def diff(a, b):
    if len(a) != len(b):
        return [f"plain Docker ran {len(a)} parts, ZeroOS {len(b)}"]
    out = []
    for x, y in zip(a, b):
        for k in x:
            if x[k] != y.get(k):
                out.append(f'{x["service"]}: {k}: Docker {x[k]!r}, ZeroOS {y.get(k)!r}')
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1"); ap.add_argument("--user", default="admin"); ap.add_argument("--password", required=True)
    ap.add_argument("--cases", default=os.path.join(os.path.dirname(__file__), "cases")); ap.add_argument("--casaos", type=int, default=0)
    ap.add_argument("--only", default=""); ap.add_argument("--skip", default=""); ap.add_argument("--settle", type=int, default=40); ap.add_argument("--datadir", default="/var/lib/zeroos")
    ap.add_argument("--keep-images", action="store_true"); ap.add_argument("--out", default="")
    args = ap.parse_args()
    z = ZeroOS(args.base, args.user, args.password)
    cases = load_cases(args)
    rows, failed = [], 0
    for i, case in enumerate(cases, 1):
        print(f"[{i}/{len(cases)}] {case['name']}", flush=True)
        got, why = pull(case)
        if not got:
            rows.append((case["name"], "not run", "its images couldn't be downloaded", why.replace("\n", " ")[-200:]))
            print("   ", rows[-1][1], flush=True)
            continue
        pok, pout, psnap, pprobe = run_plain(case, args.settle)
        shutil.rmtree("/DATA", ignore_errors=True)  # CasaOS apps write there
        zok, zout, zsnap, zprobe, _ = run_zeroos(z, case, args.settle, args.datadir)
        shutil.rmtree("/DATA", ignore_errors=True)
        problems = []
        if pok != zok:
            problems.append(f"plain Docker {'started it' if pok else 'did not start it'}, ZeroOS {'did' if zok else 'did not'}: " + (zout if not zok else pout).replace("\n", " ")[-300:])
        problems += diff(psnap, zsnap)
        if pprobe != zprobe:
            problems.append(f"check: Docker said {pprobe!r}, ZeroOS {zprobe!r}")
        running = sum(1 for x in psnap if x["running"])
        rows.append((case["name"], "same" if not problems else "DIFFERENT", f"{running}/{len(psnap)} parts running" if pok else "Docker couldn't start it either", "; ".join(problems)))
        failed += bool(problems)
        print("   ", rows[-1][1], rows[-1][2], rows[-1][3][:400], flush=True)
        if not args.keep_images:
            sh("docker", "image", "prune", "-af")
    ran = sum(1 for r in rows if r[1] != "not run")
    report = f"# ZeroOS against plain Docker\n\n{ran - failed} of {ran} compose files came out the same ({len(rows) - ran} couldn't be downloaded).\n\n| Compose file | Result | With plain Docker | Differences |\n|---|---|---|---|\n"
    report += "".join(f"| {a} | {b} | {c} | {d.replace('|', '/')} |\n" for a, b, c, d in rows)
    if args.out:
        open(args.out, "w").write(report)
    print(report)
    sys.exit(1 if failed else 0)

if __name__ == "__main__":
    main()

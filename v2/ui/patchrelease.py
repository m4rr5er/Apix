# release-parity patch set:
# 1) bundle pi-host into the installer resources
# 2) host_script_path(): probe install-dir resource copies before the dev fallback
# 3) host.mjs watchdog: verify the parent image name (PID-reuse bulletproofing)
import json, re

# ---- 1) tauri.conf.json — bundle resources map ----------------------------
cpath = '/mnt/c/projects/APIX/v2/src-tauri/tauri.conf.json'
c = json.load(open(cpath, encoding='utf8'))
bundle = c.get('bundle') or {}
res = bundle.get('resources') or {}
assert isinstance(res, dict) or res == {}, 'unexpected resources shape'
res['../pi-host'] = 'pi-host'
bundle['resources'] = res
c['bundle'] = bundle
json.dump(c, open(cpath, 'w', encoding='utf8'), indent=2, ensure_ascii=False)
print('1) bundle resources wired')

# ---- 2) rust resolution ---------------------------------------------------
rp = '/mnt/c/projects/APIX/v2/src-tauri/src/ipc.rs'
t = open(rp, encoding='utf8').read()
old_fn = t[t.index('fn host_script_path() -> PathBuf {'):]
old_fn = old_fn[:old_fn.index('\n}\n') + 3]
new_fn = '''fn host_script_path() -> PathBuf {
    // Packaged layout: pi-host ships inside the installer's resource payload
    // (bundle.resources maps ../pi-host -> pi-host) and lands beside the exe.
    // Probe the plausible resource roots FIRST — the dev path is only a
    // fallback, so a field install never depends on a compile-time machine path.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for cand in [
                dir.join("pi-host").join("host.mjs"),
                dir.join("resources").join("pi-host").join("host.mjs"),
            ] {
                if cand.exists() {
                    return cand;
                }
            }
        }
    }
    // Dev layout: v2/pi-host/host.mjs relative to the crate.
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("pi-host").join("host.mjs");
    let canonical = dev.canonicalize().unwrap_or(dev);
    // canonicalize() on Windows yields \\\\?\\ verbatim paths which node.js cannot
    // parse as a script argument (fails with EISDIR on 'C:') — strip the prefix.
    let s = canonical.to_string_lossy();
    match s.strip_prefix(r"\\?\\") {
        Some(stripped) => PathBuf::from(stripped),
        None => canonical,
    }
}
'''
t = t.replace(old_fn, new_fn, 1)
open(rp, 'w', encoding='utf8').write(t)
print('2) rust resolution rewritten')

# ---- 3) host.mjs image-name verification -----------------------------------
hp = '/mnt/c/projects/APIX/v2/pi-host/host.mjs'
h = open(hp, encoding='utf8').read()
old_watch = '''const parentPid = process.ppid;
if (parentPid && parentPid > 1) {
  const reaper = setInterval(() => {
    let alive = true;
    try {
      process.kill(parentPid, 0);
    } catch (e) {
      // ESRCH = gone; EPERM = exists but foreign — still alive for our purposes
      alive = e?.code === "EPERM";
    }
    if (!alive) {
      log("info", "parent pid " + parentPid + " gone — self-reaping orphan host");
      process.exit(0);
    }
  }, 5000);
  reaper.unref?.();
}'''
assert old_watch in h, 'watchdog block not found verbatim'
new_watch = '''const parentPid = process.ppid;
if (parentPid && parentPid > 1) {
  // PID-existence alone is not proof of parentage — Windows recycles pids, so a
  // dead parent's slot can be reincarnated as a stranger. tasklist settles it:
  // the pid must exist AND its image must be the apix shell. tasklist itself
  // erroring is inconclusive (skip the cycle) — only a definitive answer acts.
  const reaper = setInterval(() => {
    execFile("tasklist", ["/FI", "PID eq " + parentPid, "/FO", "CSV", "/NH"], (err, stdout) => {
      if (err) return;
      const row = (stdout || "").trim().toLowerCase();
      const dead = row.includes("no tasks") || (row.startsWith('"') && !row.startsWith('"apix.exe"'));
      if (dead) {
        log("info", "parent pid " + parentPid + " gone or reincarnated — self-reaping orphan host");
        process.exit(0);
      }
    });
  }, 5000);
  reaper.unref?.();
}'''
h = h.replace(old_watch, new_watch, 1)
# execFile import — attach to the url import line region (ESM)
if 'import { execFile } from "node:child_process";' not in h:
    anchor = 'import crypto from "node:crypto";'
    assert anchor in h
    h = h.replace(anchor, anchor + '\nimport { execFile } from "node:child_process";', 1)
open(hp, 'w', encoding='utf8').write(h)
print('3) watchdog image verification armed')

# locale-proof the watchdog: positive identification instead of message matching.
# "no tasks" is English-only — localized Windows prints the INFO line in the
# system language, so absence-of-parent must be decided structurally:
# a live parent produces a CSV row whose FIRST field is exactly "apix.exe";
# anything else (empty, localized info text, a reincarnated stranger) is death.
p = '/mnt/c/projects/APIX/v2/pi-host/host.mjs'
t = open(p, encoding='utf8').read()
old = '''      const row = (stdout || "").trim().toLowerCase();
      const dead = row.includes("no tasks") || (row.startsWith('"') && !row.startsWith('"apix.exe"'));
      if (dead) {'''
assert old in t, 'watchdog logic not found'
new = '''      const row = (stdout || "").trim().toLowerCase();
      // locale-proof: positive identification only. tasklist's empty-result
      // message is localized text we cannot match — but it never starts with
      // the quoted image name, so anything that is not exactly our parent is death
      const alive = row.startsWith('"apix.exe"');
      if (!alive) {'''
t = t.replace(old, new, 1)
open(p, 'w', encoding='utf8').write(t)
print('locale-proof watchdog in dev source')

# propagate to the installed copy — the app loads the host from the install
# dir since the packaging bridge landed; file-copy deploy, no rebuild needed
import shutil
dst = r'\\?\C:\Users\NPC-341\AppData\Local\Apix2\pi-host\host.mjs'.replace('\\\\?\\', '')
try:
    shutil.copyfile(p, dst)
    print('installed copy updated')
except Exception as e:
    print('install copy failed:', e)

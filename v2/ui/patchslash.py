# char-exact repair of the verbatim-prefix strip line in ipc.rs
p = '/mnt/c/projects/APIX/v2/src-tauri/src/ipc.rs'
t = open(p, encoding='utf8').read()
lines = t.split('\n')
for i, ln in enumerate(lines):
    if 'strip_prefix' in ln:
        # verbatim prefix chars: \ \ ? \ — build them numerically, no escapes
        lines[i] = '    match s.strip_prefix(r"' + chr(92) + chr(92) + '?' + chr(92) + '") {'
        print('fixed line:', repr(lines[i]))
        break
t = '\n'.join(lines)
open(p, 'w', encoding='utf8').write(t)
print('written')

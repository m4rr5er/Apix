# fix the mangled template-literal escape in App.tsx
p = '/mnt/c/projects/APIX/v2/ui/src/App.tsx'
t = open(p, encoding='utf8').read()
bad = 'page-keepalive\\${page'
if bad in t:
    t = t.replace('\\${page', '${page')
    open(p, 'w', encoding='utf8').write(t)
    print('escape fixed')
else:
    # maybe the backslash doubled differently — inspect the actual line
    for line in t.splitlines():
        if 'page-keepalive' in line:
            print('LINE:', repr(line[:140]))

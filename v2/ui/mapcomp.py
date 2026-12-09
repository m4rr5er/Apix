import re
lines = open('/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx', encoding='utf8').read().split('\n')
pat = re.compile(r'className="composer[-\w ]*"')
for i in range(1990, 2620):
    if i >= len(lines):
        break
    l = lines[i]
    if pat.search(l):
        depth = (len(l) - len(l.lstrip())) // 2
        print(f'{i+1} d{depth} {l.strip()[:75]}')

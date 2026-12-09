# extract the four control blocks verbatim from SessionDetailPage for study/grafting
lines = open('/mnt/c/projects/APIX/v2/ui/src/pages/SessionDetailPage.tsx', encoding='utf8').read().split('\n')
blocks = {
    'plus': (2287, 2358),
    'security': (2359, 2387),
    'phrases': (2388, 2440),
    'cascade': (2445, 2544),
}
out = []
for name, (a, b) in blocks.items():
    out.append(f'===== {name} {a}-{b} =====')
    out.extend(lines[a - 1:b])
open('/mnt/c/projects/APIX/v2/ui/graft-source.txt', 'w', encoding='utf8').write('\n'.join(out))
print('extracted', sum(b - a + 1 for a, b in blocks.values()), 'lines')

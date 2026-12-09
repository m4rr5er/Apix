import re, sys, subprocess

def analyze(svgtext):
    chips = [(float(m.group(1)), float(m.group(2)), float(m.group(1))+float(m.group(3)), float(m.group(2))+18)
             for m in re.finditer(r'<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="18"', svgtext)]
    nodes = [(float(m.group(1)), float(m.group(2)), float(m.group(1))+float(m.group(3)), float(m.group(2))+float(m.group(4)))
             for m in re.finditer(r'<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="9"', svgtext)]
    def area(a, b):
        ox = min(a[2], b[2]) - max(a[0], b[0]); oy = min(a[3], b[3]) - max(a[1], b[1])
        return max(0, ox) * max(0, oy)
    chip_node = sum(area(c, n) for c in chips for n in nodes)
    chip_chip = sum(area(chips[i], chips[j]) for i in range(len(chips)) for j in range(i+1, len(chips)))
    return chip_node, chip_chip, len(chips)

total = 0
for f in [None, 'fanout.json', 'fanoutlr.json']:
    cmd = 'cmd.exe /c "cd /d C:\projects\APIX\v2\ui && node elkvisual.mjs' + (f' {f}' if f else '') + '"'
    subprocess.run(cmd, shell=True, capture_output=True)
    svg = open('elktest.svg', encoding='utf8').read()
    cn, cc, n = analyze(svg)
    print(f or 'main', '| chip-node overlap px2:', round(cn), '| chip-chip px2:', round(cc), '| chips:', n)
    total += cn + cc
print('TOTAL overlap px2:', round(total))

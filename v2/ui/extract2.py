import json, glob, os
# scan recently modified jsonl files for the microservices diagram fence
cands = sorted(glob.glob('/mnt/c/Users/NPC-341/.pi/agent/sessions/*/*.jsonl'), key=os.path.getmtime, reverse=True)[:8]
fence = '```diagram'
for f in cands:
    try:
        txt = open(f, encoding='utf8', errors='replace').read()
    except Exception:
        continue
    idx = txt.rfind(fence)
    if idx < 0:
        continue
    # the fence content is jsonl-escaped inside a json string — unescape the whole tail region first
    tail = txt[idx:idx + 8000]
    # find the json payload start after the fence marker newline
    nl = tail.find('\\n')
    if nl < 0:
        continue
    body = tail[nl + 2:]
    # the fence ends with \n``` — in escaped form
    endmark = body.find('\\n```')
    if endmark < 0:
        continue
    body = body[:endmark]
    # unescape json string escapes
    body = body.replace('\\n', '\n').replace('\\"', '"').replace('\\\\', '\\')
    try:
        d = json.loads(body)
    except Exception as e:
        print(os.path.basename(f), 'parse fail:', str(e)[:80])
        continue
    nodes = d.get('nodes', [])
    if len(nodes) >= 6:
        json.dump(d, open('realai.json', 'w', encoding='utf8'), ensure_ascii=False, indent=1)
        print('EXTRACTED from', os.path.basename(f), ': nodes', len(nodes), 'edges', len(d.get('edges', [])), 'groups', len(d.get('groups', [])))
        break
else:
    print('nothing found')

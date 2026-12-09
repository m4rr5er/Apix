import re
p = '/mnt/c/projects/APIX/note/performance.md'
t = open(p, encoding='utf8').read()

# cut the corrupted P4 entry and rewrite it cleanly
idx = t.find('## P4')
assert idx > 0, 'P4 entry missing'
t = t[:idx].rstrip() + '\n'

entry = '''
## P4 — conhost 僵尸控制台(pi-host 泄漏次生灾害)

**现象**:任务管理器 5 个「控制台窗口主机」各占 ~10.5% CPU,合计 53%,机器总负载 71%。

**根因链**:GUI 程序(Apix)spawn 控制台子进程(node pi-host)→ 系统创建 headless conhost → pi-host 泄漏(P2 修复前)期间宿主死亡,但其 spawn 的工具 shell 孙进程继承控制台句柄 → 句柄不死 conhost 无法退出,输入循环无人读取进入忙等空转。单个累计 CPU 高达 59.6 万秒(单核满转 7 天)。

**处置**:5 具僵尸(pid 9172/27400/33556/34764/9948,生于 11/30-12/05)全部处决;处决前后护卫验证 mongod/mysqld/sing-box/verge-mihomo/python 零误伤。**CPU 71% → 1%**。

**预防**:P2 的 pi-host 看门狗已从源头斩断产生链(宿主随父死 → 孙链瓦解 → 无人继承控制台)。本案例是修复前时代的历史遗留,理论上不复发;若复查再现,优先怀疑宿主泄漏复活。

**教训**:Windows 上 GUI 程序 spawn 控制台子进程必产生 conhost;排查机器高负载时,「父进程 DEAD + headless 参数 + 天文累计 CPU」三元组即僵尸控制台的指纹。排查脚本:template 见会话留存 conprobe.ps1/condeep.ps1/conkill.ps1。
'''
open(p, 'w', encoding='utf8').write(t.rstrip() + '\n' + entry)
print('P4 rewritten clean')

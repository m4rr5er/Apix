// WorkingIndicator — the live "ai is working" line pinned at the timeline tail.
// Apex-flavored rotating verbs + a timer that shares its wall-clock origin with
// the artifact duration (turnClockRef start) — the two numbers agree by
// construction, not by alignment.
//
// Word machine: three pools. phase pools dominate (70%) and escalate with
// elapsed time (drop → rotate → fight → final ring), legend moves add cross-phase
// variety (26%), eggs are rare treats (4%, at most one per mount — scarcity is
// the soul of an easter egg). All knobs are constants: tune without touching logic.
import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { settingsAtom } from "../atoms";
import workingCube from "../assets/working-cube.png";
import workingCubeStill from "../assets/working-cube-still.png";

const PHASE_WORDS: readonly string[][] = [
  // 落地发育 0-30s
  ["跳伞中", "捡枪中", "搜房中", "开补给箱中", "复制器开工中"],
  // 跑圈转移 30-90s
  ["跑毒中", "转点中", "进圈中", "滑铲赶路中", "扫信标中"],
  // 交战 90s-3min
  ["架枪中", "拉枪线中", "破甲中", "舔包中", "拉大电中", "拉人中", "正在使用小型护盾电池", "正在使用注射器", "正在使用护盾电池"],
  // 决赛圈 3min+
  ["决赛圈对峙中", "卡毒边中", "抢高点中", "造牌子中", "冲击捍卫者中", "正在使用医疗箱", "正在使用凤凰治疗包", "正在使用绝招加速剂"],
];

const LEGEND_WORDS: readonly string[] = [
  "正在注射兴奋剂", "正在部署跳板", "正在甩出抓钩", "正在架设滑索", "正在穿越虚空",
  "正在开启维度裂缝", "正在扫描踪迹", "正在释放侦察无人机", "正在启动EMP", "正在开设黑市",
  "正在部署诱饵分身", "正在呼叫空袭", "正在布置毒气陷阱", "正在启动重力电梯", "正在释放纽特",
  "正在投掷集束炸弹", "正在点火起飞", "正在架设塞拉机枪", "正在部署治疗无人机", "正在安放死亡图腾",
  "正在展开移动护盾",
];

const EGG_WORDS: readonly string[] = [
  "正在马枪", "正在给敌人送快递", "正在与服务器作斗争", "正在给莫桑比克上膛",
  "正在蹲起蹲起", "正在扔全息喷漆", "正在查看击杀回放", "正在整理背包", "正在听声辨位",
];

// phase boundaries in elapsed ms: 30s / 90s / 3min
const PHASE_BOUNDS = [30_000, 90_000, 180_000] as const;
// pool draw weights: phase 70% / legend 26% / egg 4%
const PHASE_WEIGHT = 0.7;
const LEGEND_WEIGHT = 0.26;
// rotation cadence: uniform random in [min, max] ms — predictable rhythm kills the illusion of life
const ROTATE_MIN_MS = 2500;
const ROTATE_MAX_MS = 3500;

function phaseOf(elapsedMs: number): number {
  if (elapsedMs < PHASE_BOUNDS[0]) return 0;
  if (elapsedMs < PHASE_BOUNDS[1]) return 1;
  if (elapsedMs < PHASE_BOUNDS[2]) return 2;
  return 3;
}

function drawFromPool(pool: readonly string[], avoid: string): string {
  if (pool.length === 1) return pool[0];
  let w = pool[Math.floor(Math.random() * pool.length)];
  // no immediate repeats — a repeat reads as a stutter, not as life
  while (w === avoid) w = pool[Math.floor(Math.random() * pool.length)];
  return w;
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function WorkingIndicator({ startMs }: { startMs: number }) {
  const lang = useAtomValue(settingsAtom)?.language;
  const reduceMotion = useMemo(
    () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false),
    [],
  );
  const [elapsed, setElapsed] = useState(0);
  const [word, setWord] = useState<string>(() => drawFromPool(PHASE_WORDS[0], ""));
  const machineRef = useRef({ lastWord: "", eggUsed: false, phase: 0 });

  useEffect(() => {
    const t0 = startMs > 0 ? startMs : Date.now();
    const machine = machineRef.current;
    machine.phase = phaseOf(Date.now() - t0);
    setWord((cur) => {
      machine.lastWord = cur;
      return cur;
    });

    // elapsed ticker — also the phase-transition detector: crossing a boundary
    // forces an immediate phase-pool swap because the escalation IS the event
    const tick = window.setInterval(() => {
      const el = Date.now() - t0;
      setElapsed(el);
      const ph = phaseOf(el);
      if (ph !== machine.phase) {
        machine.phase = ph;
        const w = drawFromPool(PHASE_WORDS[ph], machine.lastWord);
        machine.lastWord = w;
        setWord(w);
      }
    }, 1000);

    // rotation scheduler — recursive timeout, randomized cadence
    let dead = false;
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (dead) return;
        const roll = Math.random();
        let pool: readonly string[];
        let egg = false;
        if (roll < PHASE_WEIGHT) {
          pool = PHASE_WORDS[machine.phase];
        } else if (roll < PHASE_WEIGHT + LEGEND_WEIGHT || machine.eggUsed) {
          pool = LEGEND_WORDS;
        } else {
          pool = EGG_WORDS;
          egg = true;
        }
        const w = drawFromPool(pool, machine.lastWord);
        if (egg) machine.eggUsed = true;
        machine.lastWord = w;
        setWord(w);
        schedule();
      }, ROTATE_MIN_MS + Math.random() * (ROTATE_MAX_MS - ROTATE_MIN_MS));
    };
    schedule();

    return () => {
      dead = true;
      window.clearInterval(tick);
      window.clearTimeout(timer);
    };
  }, [startMs]);

  return (
    <div className="working-indicator">
      <img className="working-cube" src={reduceMotion ? workingCubeStill : workingCube} alt="" draggable={false} />
      <span key={word} className="working-word">
        {lang === "en" ? "Working" : word}
      </span>
      <span className="working-sep">·</span>
      <span className="working-time">{formatElapsed(elapsed)}</span>
    </div>
  );
}

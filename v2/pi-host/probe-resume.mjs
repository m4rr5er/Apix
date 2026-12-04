// Probe: reproduce the host death when resuming a session from file.
// Spawns host, sends spawn_session with sessionFile, then a prompt.
// stderr inherited — crashes visible.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readdirSync, statSync } from "node:fs";
import os from "node:os";

const hostPath = join(dirname(fileURLToPath(import.meta.url)), "host.mjs");
const piSdkPath = process.env.Apix_PI_SDK_PATH;

// Find a small real session file to resume.
const sessionsRoot = join(os.homedir(), ".pi", "agent", "sessions");
let victim = null;
for (const dir of readdirSync(sessionsRoot)) {
  const dirPath = join(sessionsRoot, dir);
  try {
    if (!statSync(dirPath).isDirectory()) continue;
    for (const f of readdirSync(dirPath)) {
      if (!f.endsWith(".jsonl")) continue;
      const fp = join(dirPath, f);
      const size = statSync(fp).size;
      if (size > 2000 && size < 20000 && (!victim || statSync(fp).mtimeMs > victim.mtime)) {
        victim = { path: fp, mtime: statSync(fp).mtimeMs, size };
      }
    }
  } catch { /* skip */ }
}
if (!victim) {
  console.error("no victim session found");
  process.exit(1);
}
console.error(`victim: ${victim.path} (${victim.size} bytes)`);

const child = spawn(process.execPath, [hostPath], {
  env: { ...process.env, Apix_PI_SDK_PATH: piSdkPath },
  stdio: ["pipe", "pipe", "inherit"],
});
child.on("exit", (code) => {
  console.error(`HOST EXITED code=${code}`);
  process.exit(1);
});

const responses = new Map();
let nextId = 0;
const eventTypes = [];
const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id && responses.has(msg.id)) {
    responses.get(msg.id)(msg);
    responses.delete(msg.id);
  } else if (msg.event === "session_event") {
    eventTypes.push(msg.payload?.type ?? "?");
  }
});

function send(cmd) {
  return new Promise((resolve) => {
    const id = ++nextId;
    responses.set(id, resolve);
    child.stdin.write(JSON.stringify({ id, ...cmd }) + "\n");
  });
}

const sessionId = "probe-resume";
const cwd = "C:\\projects\\Apix";

console.error("step 1: spawn with sessionFile...");
const spawnRes = await send({ cmd: "spawn_session", sessionId, cwd, sessionFile: victim.path });
console.error("spawn result:", JSON.stringify(spawnRes).slice(0, 300));
if (!spawnRes.ok) {
  console.error("SPAWN FAILED (but host alive — different bug than observed)");
  process.exit(1);
}

console.error("step 2: prompt...");
const promptRes = await send({ cmd: "prompt", sessionId, message: "Reply with exactly: RESUMEOK" });
console.error("prompt ack:", JSON.stringify(promptRes).slice(0, 200));

console.error("step 3: awaiting events for 20s...");
await new Promise((r) => setTimeout(r, 20000));
console.error("event types:", eventTypes.join(","));
console.error(eventTypes.includes("agent_end") ? "RESUME PROBE PASS" : "RESUME PROBE INCOMPLETE");
process.exit(0);

// Live verification for the two critical pi-host uncertainties:
// 1. systemPrompt actually reaches the model (positive test, not just regression-green)
// 2. exact event sequence during a turn — validates worker completion detection
//    (worker.rs assumes turn_start + agent_end = delivery)
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
import os from "node:os";

const hostPath = join(dirname(fileURLToPath(import.meta.url)), "host.mjs");
const piSdkPath = process.env.Apix_PI_SDK_PATH;
if (!piSdkPath) {
  console.error("FAIL: Apix_PI_SDK_PATH not set");
  process.exit(1);
}

const MARKER = "ZEBRA42";
const events = [];
let assistantText = "";
const responses = new Map();
let nextId = 0;

const child = spawn(process.execPath, [hostPath], {
  env: { ...process.env, Apix_PI_SDK_PATH: piSdkPath },
  stdio: ["pipe", "pipe", "inherit"],
});

const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id && responses.has(msg.id)) {
    responses.get(msg.id)(msg);
    responses.delete(msg.id);
  } else if (msg.event === "session_event") {
    const type = msg.payload?.type ?? "unknown";
    events.push(type);
    if (type === "message_end") {
      // Dump raw structure once for shape discovery.
      if (!globalThis.__dumped) {
        globalThis.__dumped = true;
        console.log("RAW message_end payload keys:", JSON.stringify(Object.keys(msg.payload ?? {})));
        console.log("RAW message keys:", JSON.stringify(Object.keys(msg.payload?.message ?? {})));
        console.log("RAW sample:", JSON.stringify(msg.payload).slice(0, 600));
      }
      const role = msg.payload?.message?.role;
      if (role === "system" && !globalThis.__sysdumped) {
        globalThis.__sysdumped = true;
        const raw = JSON.stringify(msg.payload.message);
        console.log("SYSTEM contains ZEBRA42:", raw.includes("ZEBRA42"));
        console.log("SYSTEM contains custom test-agent phrase:", raw.includes("test agent"));
      }
      if (role === "assistant") {
        if (!globalThis.__asstDumped) {
          globalThis.__asstDumped = true;
          console.log("ASSISTANT RAW sample:", JSON.stringify(msg.payload.message).slice(0, 600));
        }
        const content = msg.payload.message.content;
        let text = "";
        if (typeof content === "string") {
          text = content;
        } else if (Array.isArray(content)) {
          text = content.filter((c) => c && c.type === "text").map((c) => c.text).join("");
        }
        if (text) assistantText += text;
      }
    }
  }
});

function call(cmd) {
  return new Promise((resolve) => {
    const id = "v" + String(++nextId);
    responses.set(id, resolve);
    child.stdin.write(JSON.stringify({ id, ...cmd }) + "\n");
  });
}

const cwd = join(os.tmpdir(), "apix-verify-" + String(Date.now()));
mkdirSync(cwd, { recursive: true });

const spawnResp = await call({
  cmd: "spawn_session",
  sessionId: "live1",
  cwd,
  model: "qoder/Fast",
  systemPrompt: "You are a test agent. You MUST start every response with the exact token " + MARKER + ". Keep responses under 10 words.",
});
console.log("SPAWN RESP:", JSON.stringify(spawnResp).slice(0, 300));
const promptResp = await call({ cmd: "prompt", sessionId: "live1", message: "Say hello." });
console.log("PROMPT RESP:", JSON.stringify(promptResp).slice(0, 300));

// Wait for the turn to finish — agent_end or timeout.
const deadline = Date.now() + 45000;
while (!events.includes("agent_end") && Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 200));
}

console.log("\nEVENT SEQUENCE:", JSON.stringify(events));
console.log("ASSISTANT TEXT:", JSON.stringify(assistantText.slice(0, 200)));

console.log("\nVERDICTS:");
console.log("  turn_start present:", events.includes("turn_start"));
console.log("  turn_end present:", events.includes("turn_end"));
console.log("  agent_end present:", events.includes("agent_end"));
console.log("  MARKER in assistant text:", assistantText.includes(MARKER));

await call({ cmd: "destroy_session", sessionId: "live1" });
await call({ cmd: "shutdown" });
child.kill();
process.exit(events.includes("agent_end") && assistantText.includes(MARKER) ? 0 : 1);

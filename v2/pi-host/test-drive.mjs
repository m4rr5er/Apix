// Standalone integration test for pi-host host.mjs
// Spawns the host, drives the protocol, asserts behavior, prints PASS/FAIL per check.
import { spawn } from "node:child_process";

const HOST = "C:\\projects\\Apix\\v2\\pi-host\\host.mjs";
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

const child = spawn("C:\\nvm4w\\nodejs\\node.exe", ["--expose-gc", HOST], {
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.on("data", (d) => console.log("[stderr]", String(d).slice(0, 200)));

let buf = "";
const pending = new Map();
const eventLog = [];
let nextId = 1;

child.stdout.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.event) {
      eventLog.push(msg);
      if (msg.event === "session_event" && msg.payload?.type === "agent_end") {
        agentEndResolve?.(msg);
      }
    } else if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

function send(cmd) {
  const id = "t" + nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ id, ...cmd }) + "\n");
  });
}

let agentEndResolve = null;
function waitAgentEnd(timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    agentEndResolve = resolve;
    setTimeout(() => reject(new Error("agent_end timeout")), timeoutMs);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// wait for host_ready
await sleep(1200);
check("host boots and stays alive", child.exitCode === null);

// 1. host_status before sessions
const s0 = await send({ cmd: "host_status" });
check("host_status baseline", s0.ok && s0.data.rssMB > 0, `rss=${s0.data?.rssMB}MB`);

// 2. spawn two sessions
const sp1 = await send({ cmd: "spawn_session", sessionId: "alpha", cwd: "C:\\projects\\tauri-spike" });
check("spawn alpha", sp1.ok, sp1.error || `file=${sp1.data?.sessionFile}`);
const sp2 = await send({ cmd: "spawn_session", sessionId: "beta", cwd: "C:\\projects\\tauri-spike" });
check("spawn beta", sp2.ok, sp2.error || `file=${sp2.data?.sessionFile}`);

// 3. memory after 2 sessions
const s1 = await send({ cmd: "host_status" });
const marginal = s1.data.rssMB - s0.data.rssMB;
check("2-session marginal memory", s1.ok, `baseline=${s0.data.rssMB} now=${s1.data.rssMB} marginal2=${marginal}MB sessions=${s1.data.sessions}`);

// 4. duplicate spawn rejected
const dup = await send({ cmd: "spawn_session", sessionId: "alpha", cwd: "C:\\projects\\tauri-spike" });
check("duplicate spawn rejected", !dup.ok);

// 5. real prompt round-trip on alpha
if (sp1.ok) {
  const endPromise = waitAgentEnd().catch((e) => null);
  const pr = await send({ cmd: "prompt", sessionId: "alpha", message: "只回复两个字：收到。不要说任何其他内容。" });
  check("prompt accepted", pr.ok, pr.error || "");
  const endMsg = await endPromise;
  check("agent_end event received", !!endMsg, endMsg ? "round-trip complete" : "timeout");
  const eventTypes = new Set(eventLog.filter((e) => e.sessionId === "alpha").map((e) => e.payload?.type));
  check("event stream flows (multi-type)", eventTypes.size >= 2, [...eventTypes].slice(0, 6).join(","));
}

// 6. state query
const st = await send({ cmd: "get_state", sessionId: "alpha" });
check("get_state", st.ok && typeof st.data.isIdle === "boolean", `idle=${st.data?.isIdle} msgs=${st.data?.messageCount}`);

// 7. session resume — destroy alpha then respawn from its sessionFile
const alphaFile = sp1.data?.sessionFile;
if (alphaFile) {
  await send({ cmd: "destroy_session", sessionId: "alpha" });
  const re = await send({ cmd: "spawn_session", sessionId: "alpha2", cwd: "C:\\projects\\tauri-spike", sessionFile: alphaFile });
  check("resume from sessionFile", re.ok && re.data?.resumed === true, re.error || "");
  const st2 = await send({ cmd: "get_state", sessionId: "alpha2" });
  check("resumed session has history", st2.ok && st2.data.messageCount > 0, `msgs=${st2.data?.messageCount}`);
  await send({ cmd: "destroy_session", sessionId: "alpha2" });
} else {
  check("resume from sessionFile", false, "no sessionFile captured");
}

// 8. destroy beta, memory behavior
const sBefore = await send({ cmd: "host_status" });
await send({ cmd: "destroy_session", sessionId: "beta" });
await sleep(500);
const sAfter = await send({ cmd: "host_status" });
check("destroy frees sessions registry", sAfter.data.sessions === 0, `rss ${sBefore.data.rssMB}→${sAfter.data.rssMB}MB`);

// 9. unknown command error path
const unk = await send({ cmd: "nonexistent" });
check("unknown command errors cleanly", !unk.ok);

// shutdown
await send({ cmd: "shutdown" });
await sleep(400);
check("host shuts down on command", child.exitCode !== null);

const passed = results.filter((r) => r.ok).length;
console.log(`\n== ${passed}/${results.length} PASS ==`);
process.exit(passed === results.length ? 0 : 1);

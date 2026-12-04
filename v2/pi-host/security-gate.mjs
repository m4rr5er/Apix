/**
 * Apix v2 security gate — ported from v1 resources/extensions/pi-deck-security-gate.ts.
 *
 * Architectural upgrade over v1: the factory closes over the host's own ask function
 * (same-process injection via extensionFactories) — no file bridges, no RPC UI relay.
 * Policy evaluation semantics are identical to v1: tool action table, dangerous bash
 * patterns, path boundaries, sensitive-file protection; only builtin tools managed.
 *
 * Policy snapshot: JSON file written by the Rust host at userData/security-policy.json,
 * hot-reloaded on mtime change (2s throttle). Missing/invalid/disabled → allow all
 * (fail-safe open, same as v1 — security is opt-in by configuration).
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const SCHEMA_VERSION = 1;
const MANAGED_TOOLS = new Set(["read", "write", "edit", "bash", "grep", "find", "ls", "ask_question"]);
const SENSITIVE_PATH_PATTERNS = [
  "(^|[\\\\/])\\.env([.$]|$)",
  "(^|[\\\\/])\\.git([\\\\/]|$)",
  "(^|[\\\\/])(id_rsa|id_ed25519|id_ecdsa)(\\.pub)?$",
  "(^|[\\\\/])\\.(npmrc|yarnrc|pnpm-workspace)([.$]|$)",
  "(\\.pem|\\.key|\\.p12)$",
];

// ── snapshot loading with mtime hot-reload (same doctrine as v1) ──

function makeSnapshotLoader(snapshotPath) {
  let snapshot = null;
  let lastLoadedAt = 0;
  let lastLoadedMtime = 0;
  const RELOAD_THROTTLE_MS = 2000;
  return function loadSnapshot() {
    const now = Date.now();
    try {
      if (!snapshotPath || !existsSync(snapshotPath)) {
        snapshot = null;
        return null;
      }
      const mtime = statSync(snapshotPath).mtimeMs;
      if (snapshot && mtime === lastLoadedMtime && now - lastLoadedAt < RELOAD_THROTTLE_MS) {
        return snapshot;
      }
      lastLoadedAt = now;
      lastLoadedMtime = mtime;
      const parsed = JSON.parse(readFileSync(snapshotPath, "utf8"));
      if (parsed.schemaVersion !== SCHEMA_VERSION) {
        snapshot = null;
        return null;
      }
      snapshot = parsed;
      return snapshot;
    } catch {
      snapshot = null;
      return null;
    }
  };
}

// ── pure rule evaluation (identical semantics to v1 policy.ts) ──

function normalizePath(p) {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isPathInsideRoot(target, root) {
  const t = normalizePath(target).toLowerCase();
  const r = normalizePath(root).toLowerCase();
  if (!r || r === "/") return true;
  if (t === r) return true;
  return t.startsWith(r + "/");
}

function matchesSensitivePath(filePath) {
  const normalized = normalizePath(filePath);
  return SENSITIVE_PATH_PATTERNS.some((pattern) => {
    try {
      return new RegExp(pattern).test(normalized);
    } catch {
      return false;
    }
  });
}

function resolveLevel(config, levelId) {
  return (
    config.levels.find((level) => level.id === levelId) ??
    config.levels.find((level) => level.id === "standard") ??
    config.levels[0] ??
    null
  );
}

function evaluatePathAction(level, filePath, cwd) {
  for (const dir of level.denyDirs) {
    if (isPathInsideRoot(filePath, dir)) return "deny";
  }
  if (level.protectSensitivePaths && matchesSensitivePath(filePath)) return "deny";
  if (level.pathPolicy === "unrestricted") return null;
  if (cwd && isPathInsideRoot(filePath, cwd)) return null;
  if (level.pathPolicy === "custom") {
    for (const dir of level.customAllowDirs) {
      if (isPathInsideRoot(filePath, dir)) return null;
    }
  }
  return "deny";
}

function matchesBashDeny(level, command) {
  return level.denyBashPatterns.some((pattern) => {
    try {
      return new RegExp(pattern).test(command);
    } catch {
      return false;
    }
  });
}

function bashAction(level, command) {
  const dangerous = matchesBashDeny(level, command);
  // explicit-vs-inherited distinction (v2 semantic fix): v1 conflated the two,
  // making "non-dangerous allow + dangerous ask" inexpressible — the standard
  // level's documented semantics. Explicit bash=allow means the operator trusts
  // even dangerous commands; inherited allow (defaultAction) only covers the
  // non-dangerous case, dangerous still asks.
  const explicit = level.toolActions["bash"];
  const toolAction = explicit ?? level.defaultAction;
  if (!dangerous) return toolAction;
  if (explicit === "allow") return "allow";
  if (explicit === "deny" || level.defaultAction === "deny") return "deny";
  return "ask";
}

function fileToolAction(level, tool, filePath, cwd) {
  if (filePath) {
    const pathAction = evaluatePathAction(level, filePath, cwd);
    if (pathAction) return pathAction;
  }
  return level.toolActions[tool] ?? level.defaultAction;
}

function extractFilePath(tool, input) {
  const firstString = (...keys) => {
    for (const key of keys) {
      const value = input[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
    return undefined;
  };
  switch (tool) {
    case "read":
    case "write":
    case "edit":
      return firstString("filePath", "path", "file");
    case "grep":
    case "find":
    case "ls":
      return firstString("path", "directory", "filePath");
    default:
      return undefined;
  }
}

function absolutize(p, cwd) {
  if (isAbsolute(p)) return p;
  return resolve(cwd, p);
}

// ── extension factory ──

/**
 * Create the security gate extension factory for one session.
 * @param {object} deps
 * @param {string} deps.snapshotPath - policy snapshot JSON path
 * @param {string} deps.sessionId - host-level session identity
 * @param {(ask: {tool: string, detail: string, level: string}) => Promise<boolean>} deps.askUser
 *   host-injected approval channel: emits the ask to the UI and resolves with the decision.
 */
export function makeSecurityGateFactory({ snapshotPath, sessionId, askUser, log }) {
  const loadSnapshot = makeSnapshotLoader(snapshotPath);
  return function securityGate(pi) {
    log?.("gate-init", "session=" + sessionId + " snapshot=" + snapshotPath + " exists=" + existsSync(snapshotPath));
    pi.on("tool_call", async (event, ctx) => {
      const config = loadSnapshot();
      log?.("gate-toolcall", "tool=" + event.toolName + " enabled=" + config?.enabled);
      if (!config?.enabled) return undefined;

      const tool = event.toolName;
      if (!MANAGED_TOOLS.has(tool)) return undefined;

      const levelId = config.sessionLevels?.[sessionId] ?? config.defaultLevelId;
      const level = resolveLevel(config, levelId);
      if (!level || level.id === "off") return undefined;

      const input = event.input ?? {};
      let action;
      if (tool === "bash") {
        const command = typeof input.command === "string" ? input.command : "";
        action = bashAction(level, command);
      } else {
        const filePath = extractFilePath(tool, input);
        action = fileToolAction(level, tool, filePath ? absolutize(filePath, ctx.cwd) : undefined, ctx.cwd);
      }

      if (action === "allow") return undefined;

      const target =
        tool === "bash"
          ? typeof input.command === "string"
            ? input.command
            : ""
          : String(input.filePath ?? input.path ?? "");

      if (action === "deny") {
        return {
          block: true,
          reason: `[安全管理·${level.name}] ${tool} 调用被拒绝${target ? `: ${target.slice(0, 200)}` : ""}`,
        };
      }

      // ask: route through the host-injected approval channel; fail-closed on error
      let allowed = false;
      try {
        allowed = await askUser({ tool, detail: target.slice(0, 2000), level: level.name });
      } catch {
        allowed = false;
      }
      if (allowed) return undefined;
      return {
        block: true,
        reason: `[安全管理·${level.name}] ${tool} 调用已被用户拒绝${target ? `: ${target.slice(0, 200)}` : ""}`,
      };
    });
  };
}

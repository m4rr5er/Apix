/**
 * Apix session security gate.
 *
 * Architectural upgrade over v1: the factory closes over the host's own ask function
 * (same-process injection via extensionFactories) — no file bridges, no RPC UI relay.
 * Policy evaluation semantics are identical to v1: tool action table, dangerous bash
 * patterns, path boundaries, sensitive-file protection; only builtin tools managed.
 *
 * Policy snapshot: JSON file written by the Rust host at userData/security-policy.json,
 * checked on each decision. Only an explicit disabled policy opts out.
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

// Files may be replaced during an approval within the same timestamp tick.
function loadPolicy(snapshotPath) {
  try {
    const file = statSync(snapshotPath);
    if (!file.isFile() || file.size > 1024 * 1024) return null;
    const parsed = JSON.parse(readFileSync(snapshotPath, "utf8"));
    return parsed?.schemaVersion === SCHEMA_VERSION ? parsed : null;
  } catch {
    return null;
  }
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
  if (!Array.isArray(config.levels) || typeof levelId !== "string") return null;
  const matches = config.levels.filter((level) => level?.id === levelId);
  return matches.length === 1 ? matches[0] : null;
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
export function makeSecurityGateFactory({ snapshotPath, sessionId, askUser, isCurrent = () => true, sessionKey = () => sessionId, log }) {
  return function securityGate(pi) {
    log?.("gate-init", "session=" + sessionId + " snapshot=" + snapshotPath + " exists=" + existsSync(snapshotPath));
    pi.on("tool_call", async (event, ctx) => {
      const key = sessionKey();
      const config = loadPolicy(snapshotPath);
      log?.("gate-toolcall", "tool=" + event.toolName + " enabled=" + config?.enabled);
      const tool = event.toolName;
      if (!MANAGED_TOOLS.has(tool)) return undefined;
      if (!isCurrent()) return { block: true, reason: "Session stopped" };
      if (config?.enabled === false) return undefined;
      const unavailable = { block: true, reason: "Security policy unavailable. Check settings before retrying." };
      if (config?.enabled !== true) return unavailable;
      const levelId = config.sessionLevels?.[key] ?? config.defaultLevelId;
      const level = resolveLevel(config, levelId);
      if (!level) return unavailable;
      if (level.id === "off") return undefined;
      const strings = (list) => Array.isArray(list) && list.every(item => typeof item === "string");
      if (!strings(level.denyDirs) || !strings(level.customAllowDirs) || !strings(level.denyBashPatterns) ||
          typeof level.protectSensitivePaths !== "boolean" || !["workspace", "custom", "unrestricted"].includes(level.pathPolicy) ||
          !level.toolActions || typeof level.toolActions !== "object" || Array.isArray(level.toolActions)) return unavailable;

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
      if (action !== "ask" && action !== "deny") return unavailable;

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
      if (allowed === true && isCurrent() && key === sessionKey()) {
        const current = loadPolicy(snapshotPath);
        if (current?.enabled === true && (current.sessionLevels?.[key] ?? current.defaultLevelId) === levelId &&
            JSON.stringify(resolveLevel(current, levelId)) === JSON.stringify(level)) return undefined;
      }
      return {
        block: true,
        reason: `[安全管理·${level.name}] ${tool} 调用已被用户拒绝${target ? `: ${target.slice(0, 200)}` : ""}`,
      };
    });
  };
}

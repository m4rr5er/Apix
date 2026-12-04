// TerminalPage — industrial console. xterm.js owns the VT handshake (DSR replies
// etc.); the backend is a transparent byte pipe with 16ms/64k batching. Tabs for
// concurrent sessions, each spawned lazily on first activation.
import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import { bridge } from "../bridge";

interface TermTab {
  key: number;
  id: string | null; // backend session id once spawned
  shell: string;
  cwd: string;
}

let tabSeq = 1;

export function TerminalPage() {
  const [tabs, setTabs] = useState<TermTab[]>([{ key: 0, id: null, shell: "", cwd: "C:\\projects\\Apix" }]);
  const [activeKey, setActiveKey] = useState(0);

  const addTab = () => {
    const key = tabSeq++;
    setTabs((ts) => [...ts, { key, id: null, shell: "", cwd: "C:\\projects\\Apix" }]);
    setActiveKey(key);
  };

  const closeTab = (key: number) => {
    setTabs((ts) => {
      const next = ts.filter((t) => t.key !== key);
      if (next.length === 0) next.push({ key: tabSeq++, id: null, shell: "", cwd: "C:\\projects\\Apix" });
      return next;
    });
    setActiveKey((cur) => {
      if (cur !== key) return cur;
      const remaining = tabs.filter((t) => t.key !== key);
      return remaining[0]?.key ?? 0;
    });
  };

  return (
    <div className="page term-page">
      <header className="term-tabbar">
        <div className="term-tabs">
          {tabs.map((tab, i) => (
            <button key={tab.key} className={`term-tab${tab.key === activeKey ? " active" : ""}`} onClick={() => setActiveKey(tab.key)}>
              <span className="term-tab-label fleet-mono">{tab.shell || `终端 ${i + 1}`}</span>
              {tabs.length > 1 && (
                <span
                  className="term-tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.key);
                  }}
                >
                  ×
                </span>
              )}
            </button>
          ))}
          <button className="term-tab-add" onClick={addTab} data-tip="新终端">
            +
          </button>
        </div>
      </header>
      <div className="term-body">
        {tabs.map((tab) => (
          <TermSession key={tab.key} tab={tab} visible={tab.key === activeKey} onSpawned={(id, shell) => setTabs((ts) => ts.map((t) => (t.key === tab.key ? { ...t, id, shell } : t)))} />
        ))}
      </div>
    </div>
  );
}

function TermSession({ tab, visible, onSpawned }: { tab: TermTab; visible: boolean; onSpawned: (id: string, shell: string) => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hostRef.current || termRef.current) return;
    const term = new Terminal({
      fontFamily: "var(--font-mono)",
      fontSize: 12.5,
      lineHeight: 1.35,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 5000,
      theme: {
        background: "#0c0d0e",
        foreground: "#d4d4cf",
        cursor: "#5b8cff",
        cursorAccent: "#0c0d0e",
        selectionBackground: "rgba(91, 140, 255, 0.25)",
        black: "#0c0d0e",
        brightBlack: "#4a4a46",
        red: "#e5534b",
        green: "#57ab5a",
        yellow: "#c69026",
        blue: "#5b8cff",
        magenta: "#b083f0",
        cyan: "#39c5cf",
        white: "#d4d4cf",
        brightRed: "#f47067",
        brightGreen: "#6bc46d",
        brightYellow: "#daaa3f",
        brightBlue: "#7aa5ff",
        brightMagenta: "#c39af7",
        brightCyan: "#56d4dd",
        brightWhite: "#ecece7",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    let disposed = false;
    let unlisten: (() => void) | null = null;

    (async () => {
      try {
        const dims = { cols: term.cols, rows: term.rows };
        const spawned = await bridge.terminalSpawn(tab.cwd, undefined, dims.cols, dims.rows);
        if (disposed) {
          void bridge.terminalClose(spawned.id);
          return;
        }
        sessionIdRef.current = spawned.id;
        onSpawned(spawned.id, spawned.shell);

        unlisten = await listen<{ id: string; data: string }>("terminal://output", (evt) => {
          if (evt.payload.id === sessionIdRef.current) {
            term.write(evt.payload.data);
          }
        });

        term.onData((data) => {
          if (sessionIdRef.current) void bridge.terminalWrite(sessionIdRef.current, data);
        });
      } catch (e) {
        setError(String(e));
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
      if (sessionIdRef.current) void bridge.terminalClose(sessionIdRef.current);
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // fit on visibility + resize
  useEffect(() => {
    if (!visible) return;
    const fit = fitRef.current;
    const term = termRef.current;
    if (!fit || !term) return;
    const raf = requestAnimationFrame(() => {
      fit.fit();
      if (sessionIdRef.current) void bridge.terminalResize(sessionIdRef.current, term.cols, term.rows);
    });
    const ro = new ResizeObserver(() => {
      fit.fit();
      if (sessionIdRef.current) void bridge.terminalResize(sessionIdRef.current, term.cols, term.rows);
    });
    if (hostRef.current) ro.observe(hostRef.current);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [visible]);

  return (
    <div className={`term-session${visible ? "" : " hidden"}`}>
      {error && (
        <div className="state-block state-error">
          <div className="state-title">终端启动失败</div>
          <div className="state-detail">{error}</div>
        </div>
      )}
      <div ref={hostRef} className="term-host" />
    </div>
  );
}

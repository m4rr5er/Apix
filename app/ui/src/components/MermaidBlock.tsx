// MermaidBlock — renders ```mermaid fenced code as a real diagram.
//
// Quality contract (the user's bar: 好看、没有 bug):
// - LAZY: the mermaid library is a ~1MB chunk, dynamically imported only when
//   a diagram actually appears in a session — the main bundle never pays
// - STREAMING-GUARDED: a half-streamed fence is invalid syntax by definition.
//   while the entry streams we show the raw code with a quiet "drawing later"
//   affordance — no error flashing, no wasted parse attempts
// - THEME-TRUE: colors are read off the app's own CSS custom properties at
//   render time, so the diagram is made of the same ink as the prose around
//   it in both themes — never mermaid's stock carnival palette
// - HONEST FAILURE: invalid source renders the code plus a small error note,
//   never a broken frame, never a silent blank
// - CACHED: the lazy window unmounts off-screen rows — a module-level cache
//   keyed by source+theme keeps re-mounts instant instead of re-rendering
import { useEffect, useRef, useState, createContext, useContext } from "react";

/// the streaming flag is set at the Streamdown call site — during streaming a
/// mermaid fence is incomplete syntax and must not be parse-attempted
import { DiagramLightbox } from "./DiagramLightbox";
import { saveSvgImage } from "./diagramImage";
import { MIcon } from "./MIcon";
import { useT } from "../i18n";
export const MermaidStreamingContext = createContext(false);

type MermaidApi = typeof import("mermaid").default;
let mermaidPromise: Promise<MermaidApi> | null = null;
function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const m = mod.default;
      m.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        fontFamily: "inherit",
      });
      return m;
    });
  }
  return mermaidPromise;
}

// bounded svg cache — diagrams are immutable per source+theme, and re-mounting
// (lazy window scrolling, archive expand/collapse) must be instant
const svgCache = new Map<string, string>();
const CACHE_CAP = 60;
function cacheGet(key: string): string | undefined {
  const hit = svgCache.get(key);
  if (hit !== undefined) {
    // refresh recency — simple LRU-ish behavior
    svgCache.delete(key);
    svgCache.set(key, hit);
  }
  return hit;
}
function cacheSet(key: string, svg: string): void {
  svgCache.set(key, svg);
  if (svgCache.size > CACHE_CAP) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) svgCache.delete(oldest);
  }
}

let idSeq = 0;

// theme flips must re-render every mounted diagram — one shared observer on
// the root element's data-theme attribute, fanning out to subscribers
const themeListeners = new Set<() => void>();
let themeObserverArmed = false;
function armThemeObserver(): void {
  if (themeObserverArmed || typeof document === "undefined") return;
  themeObserverArmed = true;
  new MutationObserver(() => themeListeners.forEach((fn) => fn())).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
}
function useThemeEpoch(): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    armThemeObserver();
    const bump = () => setEpoch((n) => n + 1);
    themeListeners.add(bump);
    return () => {
      themeListeners.delete(bump);
    };
  }, []);
  return epoch;
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function themeConfig() {
  const light = document.documentElement.dataset.theme === "light";
  const fg = cssVar("--fg-100", light ? "#202124" : "#ecece7");
  const fg2 = cssVar("--fg-70", light ? "#4a4a4a" : "#b8b8b2");
  const bg2 = cssVar("--bg-2", light ? "#f1f1ec" : "#1c1c1e");
  const bg3 = cssVar("--bg-3", light ? "#e7e7e1" : "#262628");
  const line = cssVar("--line-subtle", light ? "rgba(0,0,0,0.12)" : "rgba(236,236,231,0.14)");
  return {
    light,
    config: {
      theme: "base" as const,
      // smooth organic edges instead of angular wireframe polylines — the
      // single biggest "not ugly" lever mermaid offers
      flowchart: { curve: "basis" as const, padding: 10, nodeSpacing: 32, rankSpacing: 48, htmlLabels: true },
      themeVariables: {
        background: "transparent",
        // dark-theme elevation discipline: nodes must sit ABOVE the panel —
        // lighter surface, visible border, never flat boxes blending into the page
        primaryColor: bg3,
        primaryBorderColor: cssVar("--line-strong", light ? "rgba(0,0,0,0.24)" : "rgba(236,236,231,0.28)"),
        primaryTextColor: fg,
        secondaryColor: bg2,
        secondaryBorderColor: cssVar("--line-strong", light ? "rgba(0,0,0,0.24)" : "rgba(236,236,231,0.28)"),
        secondaryTextColor: fg,
        tertiaryColor: bg2,
        lineColor: fg2,
        textColor: fg,
        mainBkg: bg3,
        nodeBorder: cssVar("--line-strong", light ? "rgba(0,0,0,0.24)" : "rgba(236,236,231,0.28)"),
        clusterBkg: light ? "rgba(0,0,0,0.025)" : "rgba(255,255,255,0.03)",
        clusterBorder: line,
        titleColor: fg,
        // edge labels get a solid chip of panel color behind them — floating
        // bare text over crossing lines is the wireframe look
        edgeLabelBackground: bg2,
        actorBorder: line,
        actorBkg: bg3,
        actorTextColor: fg,
        actorLineColor: fg2,
        signalColor: fg2,
        signalTextColor: fg,
        labelTextColor: fg,
        loopTextColor: fg,
        noteBorderColor: line,
        noteBkgColor: bg3,
        noteTextColor: fg,
        fontSize: "13.5px",
      },
    },
  };
}

export function MermaidBlock({ source, compact=false }: { source: string; compact?:boolean }) {
  const t = useT();
  const [zoom,setZoom]=useState(false);
  const streaming = useContext(MermaidStreamingContext);
  const epoch = useThemeEpoch();
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [copied, setCopied] = useState<"src" | "img" | "saved" | null>(null);
  const seqRef = useRef(0);

  // mermaid's config is global to the library instance — a theme switch needs
  // re-initialization before render. initialize-per-render is cheap (pure
  // config merge) and keeps sequencing obvious; the svg cache absorbs repeats.
  useEffect(() => {
    if (streaming) return;
    const light = document.documentElement.dataset.theme === "light";
    const key = (compact ? "bubble:" : "") + (light ? "light:" : "dark:") + source;
    const hit = cacheGet(key);
    if (hit) {
      setSvg(hit);
      setError(null);
      setRendering(false);
      return;
    }
    let dead = false;
    const seq = ++seqRef.current;
    setRendering(true);
    setSvg(null);
    setError(null);
    void (async () => {
      try {
        const m = await loadMermaid();
        if (dead || seq !== seqRef.current) return;
        const { config } = themeConfig();
        const fg=cssVar("--fg-70",config.themeVariables.primaryTextColor);
        const accent=cssVar("--room-send",fg);
        const axis={xAxisLineColor:fg,xAxisLabelColor:fg,xAxisTitleColor:fg,xAxisTickColor:fg,yAxisLineColor:fg,yAxisLabelColor:fg,yAxisTitleColor:fg,yAxisTickColor:fg};
        m.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          fontFamily: "Google Sans, Noto Sans SC, sans-serif",
          ...config,
          ...(compact ? {xyChart:{width:640,height:284,titleFontSize:18},themeVariables:{...config.themeVariables,xyChart:{...axis,backgroundColor:"transparent",titleColor:fg,plotColorPalette:[accent,fg,cssVar("--ok",fg)].join(",")}}}:{}),
        });
        const id = "mmd-" + ++idSeq;
        const { svg: rendered } = await m.render(id, source);
        if (dead || seq !== seqRef.current) return;
        cacheSet(key, rendered);
        setSvg(rendered);
        setError(null);
      } catch (e) {
        if (dead || seq !== seqRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
        setSvg(null);
      } finally {
        if (!dead && seq === seqRef.current) setRendering(false);
      }
      // a diagram render leaves a hidden sandbox element in the DOM — clean it
      document.querySelectorAll(".mermaid-sandbox, [id^='dmmd-']").forEach((n) => n.remove());
    })();
    return () => {
      dead = true;
    };
  }, [source, streaming, epoch]);

  if (streaming) {
    // mid-stream: the fence is definitionally incomplete — show the code as-is
    // with a quiet hint that a diagram will replace it
    return (
      <div className="mmd-block mmd-pending">
        <div className="mmd-pending-note">{t("框架图绘制中…")}</div>
        <pre className="mmd-raw"><code>{source}</code></pre>
      </div>
    );
  }
  if (error) {
    return (
      <div className="mmd-block mmd-error">
        <div className="mmd-error-note">{t("框架图渲染失败（源语法有误）— 显示源码")}</div>
        <pre className="mmd-raw"><code>{source}</code></pre>
      </div>
    );
  }
  if (!svg) {
    return (
      <div className="mmd-block mmd-loading">
        <div className="mmd-loading-bar" />
      </div>
    );
  }
  return (
    <div className="mmd-block">
      <div className="mmd-toolbar">
        <button
          type="button"
          className="mmd-tool"
          data-tip={t("复制源代码")}
          onClick={() => {
            void navigator.clipboard.writeText(source);
            setCopied("src");
            window.setTimeout(() => setCopied((c) => (c === "src" ? null : c)), 1200);
          }}
        >
          <MIcon name={copied === "src" ? "check" : "content_copy"} size={13} /><span>{copied === "src" ? t("已复制") : t("复制源码")}</span>
        </button>
        <button
          type="button"
          className="mmd-tool"
          data-tip={t("复制为图片")}
          onClick={() => void copyAsImage(svg, setCopied)}
        >
          <MIcon name={copied === "img" ? "check" : "image"} size={13} /><span>{copied === "img" ? t("已复制") : t("复制图片")}</span>
        </button>
        <button
          type="button"
          className="mmd-tool"
          data-tip={t("保存图片")}
          onClick={() => void saveAsImage(svg, setCopied)}
        >
          <MIcon name={copied === "saved" ? "check" : "download"} size={13} /><span>{copied === "saved" ? t("已保存") : t("保存图片")}</span>
        </button>
      </div>
      <div
        className="mmd-canvas dg-clickable"
        title={t("点击放大")}
        onClick={(event) => {
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed) {
            const inside = (node: Node | null) => Boolean(node && event.currentTarget.contains(node));
            if (inside(selection.anchorNode) || inside(selection.focusNode)) return;
          }
          setZoom(true);
        }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {zoom && <DiagramLightbox svg={svg} onClose={()=>setZoom(false)} onCopyImage={()=>void copyAsImage(svg,setCopied)} onSaveImage={()=>void saveAsImage(svg,setCopied)}/>}
    </div>
  );
}

async function saveAsImage(svg: string, setCopied: (v: "saved" | null) => void): Promise<void> {
  const light = document.documentElement.dataset.theme === "light";
  if (await saveSvgImage(svg, light ? "#ffffff" : "#1a1a1c")) {
    setCopied("saved");
    window.setTimeout(() => setCopied(null), 1200);
  }
}

// rasterize the svg into a png on an offscreen canvas and put it on the
// clipboard. webfonts inside an <img>-loaded svg do not resolve (browser
// security boundary) — text rasterizes in the system fallback face, close
// enough for a paste-into-chat artifact; the vector original stays in-app
async function copyAsImage(svg: string, setCopied: (v: "img" | null) => void): Promise<void> {
  try {
    const light = document.documentElement.dataset.theme === "light";
    // flatten the svg into a standalone document with explicit size — the
    // in-app svg is max-width constrained, the export wants natural size
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      const loaded = new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error("svg decode failed"));
      });
      img.src = url;
      await loaded;
      const scale = 2; // retina-ish export — chat paste stays crisp
      const w = (img.naturalWidth || 800) * scale;
      const h = (img.naturalHeight || 600) * scale;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      // diagrams are transparent in-app — an exported image needs paper
      ctx.fillStyle = light ? "#ffffff" : "#1a1a1c";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const png = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!png) return;
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setCopied("img");
      window.setTimeout(() => setCopied(null), 1200);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    /* clipboard denial or raster failure — quiet no-op, the source copy path remains */
  }
}

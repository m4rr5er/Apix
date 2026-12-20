// Liquid-glass logo reveal engine — adapted from zanwei/glass-icon-reveal (MIT)
// / 21st.dev shepovalovdenis/liquid-glass-logo-reveal. Local only: WebGL2,
// signed-distance logo texture, spring timeline, no network or dependencies.
import { LIQUID_GLASS_FRAG, LIQUID_GLASS_VERT } from "./liquidGlassShader";

export interface LiquidGlassParams {
  originalColors: boolean;
  tileSize: number;
  logoScale: number;
  finalScale: number;
  iconPlate: boolean;
  opticalDepth: number;
  dispersion: number;
  glow: number;
  doubleBevel: number;
  bevelWidth: number;
  corner: number;
  cornerPull: number;
  cornerWidth: number;
  cornerFocus: number;
  edgeSmear: number;
  stretch: number;
  tilt: number;
  bulge: number;
  specular: number;
  halo: number;
  shadow: number;
  ripple: number;
  bounce: number;
  response: number;
  startSize: number;
  startZoom: number;
  present: number;
  drift: number;
  swell: number;
  focus: number;
  background: string;
  plateColor: string;
  logoColor: string;
}

const BASE: LiquidGlassParams = {
  originalColors: true,
  tileSize: 320,
  logoScale: 0.76,
  finalScale: 0.86,
  iconPlate: false,
  opticalDepth: 1.1,
  dispersion: 1.7,
  glow: 1.25,
  doubleBevel: 1,
  bevelWidth: 0.14,
  corner: 4.8,
  cornerPull: 2.1,
  cornerWidth: 2.2,
  cornerFocus: 0.58,
  edgeSmear: 2.85,
  stretch: 0,
  tilt: 0.35,
  bulge: 1,
  specular: 1,
  halo: 0,
  shadow: 1,
  ripple: 1,
  bounce: 0,
  response: 0.34,
  startSize: 0.2,
  startZoom: 2.6,
  present: 0.86,
  drift: 0.12,
  swell: 0.5,
  focus: 1,
  background: "#f6f6f6",
  plateColor: "#ffffff",
  logoColor: "#022680",
};

export const LIQUID_GLASS_LIGHT: LiquidGlassParams = { ...BASE };

export const LIQUID_GLASS_DARK: LiquidGlassParams = {
  ...BASE,
  logoScale: 0.78,
  finalScale: 0.9,
  iconPlate: true,
  halo: 0.8,
  shadow: 0.15,
  ripple: 0.6,
  startZoom: 2.1,
  drift: 0.06,
  opticalDepth: 0.8,
  bevelWidth: 0.2,
  dispersion: 0.95,
  glow: 0.5,
  corner: 5,
  cornerPull: 1.4,
  edgeSmear: 1.2,
  tilt: 0.2,
  cornerWidth: 1.3,
  cornerFocus: 0.42,
  background: "#121212",
  plateColor: "#07090d",
  logoColor: "#ffffff",
};

const TEX = 1024;
const BOX = 0.75;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("logo could not be read"));
    img.src = src;
  });
}

function svgToUrl(text: string): string {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== "svg") throw new Error("logo svg invalid");
  let w = parseFloat(svg.getAttribute("width") ?? "");
  let h = parseFloat(svg.getAttribute("height") ?? "");
  const vb = (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    w = vb[2];
    h = vb[3];
  }
  if (!(w > 0 && h > 0)) {
    w = 100;
    h = 100;
  }
  const s = TEX / Math.max(w, h);
  svg.setAttribute("width", String(Math.round(w * s)));
  svg.setAttribute("height", String(Math.round(h * s)));
  const out = new XMLSerializer().serializeToString(svg).replace(/currentColor/g, "#ffffff");
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(out);
}

function fitToTexture(source: CanvasImageSource, sw: number, sh: number): HTMLCanvasElement {
  const tmp = document.createElement("canvas");
  tmp.width = TEX;
  tmp.height = TEX;
  const tc = tmp.getContext("2d", { willReadFrequently: true });
  if (!tc) throw new Error("2d context missing");
  const s0 = Math.min(TEX / sw, TEX / sh);
  const dx0 = (TEX - sw * s0) / 2;
  const dy0 = (TEX - sh * s0) / 2;
  tc.drawImage(source, dx0, dy0, sw * s0, sh * s0);
  const d = tc.getImageData(0, 0, TEX, TEX).data;

  let opaque = true;
  for (let i = 3; i < d.length; i += 4 * 97) {
    if (d[i] < 250) {
      opaque = false;
      break;
    }
  }
  const key = [d[0], d[1], d[2]];
  const keyAlpha = (r: number, g: number, b: number) =>
    Math.min(1, Math.max(0, (Math.hypot(r - key[0], g - key[1], b - key[2]) / 441 - 0.08) / 0.2));

  let x0 = TEX, y0 = TEX, x1 = -1, y1 = -1;
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const i = (y * TEX + x) * 4;
      const a = opaque ? keyAlpha(d[i], d[i + 1], d[i + 2]) * 255 : d[i + 3];
      if (a > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error("logo image is empty");
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const s = TEX * BOX / Math.max(bw, bh);
  const out = document.createElement("canvas");
  out.width = TEX;
  out.height = TEX;
  const oc = out.getContext("2d", { willReadFrequently: true });
  if (!oc) throw new Error("2d context missing");
  oc.imageSmoothingQuality = "high";
  const ox = TEX / 2 - (x0 + bw / 2 - dx0) * s;
  const oy = TEX / 2 - (y0 + bh / 2 - dy0) * s;
  oc.drawImage(source, ox, oy, sw * s0 * s, sh * s0 * s);
  if (opaque) {
    const im = oc.getImageData(0, 0, TEX, TEX);
    const e = im.data;
    for (let i = 0; i < e.length; i += 4) e[i + 3] = Math.round(e[i + 3] * keyAlpha(e[i], e[i + 1], e[i + 2]));
    oc.putImageData(im, 0, 0);
  }
  return out;
}

function edt1d(grid: Float64Array, offset: number, stride: number, f: Float64Array, v: Uint16Array, z: Float64Array, INF: number) {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  f[0] = grid[offset];
  for (let q = 1, k = 0, s = 0; q < TEX; q++) {
    f[q] = grid[offset + q * stride];
    const q2 = q * q;
    do {
      const r = v[k];
      s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2;
    } while (s <= z[k] && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < TEX; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    const qr = q - r;
    grid[offset + q * stride] = f[r] + qr * qr;
  }
}

function edt(grid: Float64Array, f: Float64Array, v: Uint16Array, z: Float64Array, INF: number) {
  for (let x = 0; x < TEX; x++) edt1d(grid, x, TEX, f, v, z, INF);
  for (let y = 0; y < TEX; y++) edt1d(grid, y * TEX, 1, f, v, z, INF);
}

function buildSdf(canvas: HTMLCanvasElement): Float32Array {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2d context missing");
  const alpha = ctx.getImageData(0, 0, TEX, TEX).data;
  const INF = 1e20;
  const outer = new Float64Array(TEX * TEX);
  const inner = new Float64Array(TEX * TEX);
  for (let i = 0; i < TEX * TEX; i++) {
    const a = alpha[i * 4 + 3] / 255;
    if (a >= 1) {
      outer[i] = 0;
      inner[i] = INF;
    } else if (a <= 0) {
      outer[i] = INF;
      inner[i] = 0;
    } else {
      const dd = 0.5 - a;
      outer[i] = dd > 0 ? dd * dd : 0;
      inner[i] = dd < 0 ? dd * dd : 0;
    }
  }
  const f = new Float64Array(TEX);
  const z = new Float64Array(TEX + 1);
  const v = new Uint16Array(TEX);
  edt(outer, f, v, z, INF);
  edt(inner, f, v, z, INF);
  const sdf = new Float32Array(TEX * TEX);
  for (let i = 0; i < TEX * TEX; i++) sdf[i] = (Math.sqrt(outer[i]) - Math.sqrt(inner[i])) / TEX;
  return sdf;
}

export interface LiquidGlassLogo {
  canvas: HTMLCanvasElement;
  sdf: Float32Array;
}

export async function buildLiquidGlassLogo(svg: string): Promise<LiquidGlassLogo> {
  const img = await loadImage(svgToUrl(svg));
  const canvas = fitToTexture(img, img.naturalWidth || TEX, img.naturalHeight || TEX);
  return { canvas, sdf: buildSdf(canvas) };
}

export interface LiquidGlassFrame {
  [key: string]: number | number[];
  uBg: number[];
  uPlateCol: number[];
  uLogoCol: number[];
  uLogoOff: number[];
}

const FRAME_KEYS = [
  "uPlateScale", "uShapeN", "uCornerN", "uOptics", "uPlateAlpha", "uLogoHalf", "uBold", "uBlur", "uFrost", "uDome",
  "uDrop", "uPinch", "uTilt", "uBare", "uReach", "uCornerPull", "uStreak", "uWiden", "uSlab", "uEtaSpread", "uFocus",
  "uFocusK", "uFocusSplit", "uRimLine", "uCornerOn", "uDissolve", "uGlow", "uFaceDisp", "uVivid", "uRim", "uHalo",
  "uShadow", "uGhost", "uRipR", "uRipA", "uDepth", "uDisp", "uDouble", "uBevelW", "uSpec", "uIconPlate", "uUseColor",
  "uLightScene",
];

export interface LiquidGlassRenderer {
  setLogo(logo: LiquidGlassLogo): void;
  render(frame: LiquidGlassFrame, w: number, h: number, tilePx: number, cx?: number, cy?: number): void;
  dispose(): void;
}

export function createLiquidGlassRenderer(canvas: HTMLCanvasElement): LiquidGlassRenderer | null {
  const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });
  if (!gl) return null;
  const g = gl;
  const compile = (type: number, src: string) => {
    const sh = g.createShader(type);
    if (!sh) throw new Error("shader alloc failed");
    g.shaderSource(sh, src);
    g.compileShader(sh);
    if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(sh) ?? "shader compile failed");
    return sh;
  };
  const prog = g.createProgram();
  if (!prog) return null;
  g.attachShader(prog, compile(g.VERTEX_SHADER, LIQUID_GLASS_VERT));
  g.attachShader(prog, compile(g.FRAGMENT_SHADER, LIQUID_GLASS_FRAG));
  g.linkProgram(prog);
  if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(prog) ?? "shader link failed");
  g.useProgram(prog);

  const buf = g.createBuffer();
  g.bindBuffer(g.ARRAY_BUFFER, buf);
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  const loc = g.getAttribLocation(prog, "aPos");
  g.enableVertexAttribArray(loc);
  g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);

  const U: Record<string, WebGLUniformLocation | null> = {};
  const count = g.getProgramParameter(prog, g.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const info = g.getActiveUniform(prog, i);
    if (info) U[info.name] = g.getUniformLocation(prog, info.name);
  }
  const sdfTex = g.createTexture();
  const colTex = g.createTexture();
  g.uniform1i(U.uSdf ?? null, 0);
  g.uniform1i(U.uCol ?? null, 1);
  let hasLogo = false;

  function setLogo(logo: LiquidGlassLogo) {
    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, sdfTex);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.texImage2D(g.TEXTURE_2D, 0, g.R16F, TEX, TEX, 0, g.RED, g.FLOAT, logo.sdf);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);

    g.activeTexture(g.TEXTURE1);
    g.bindTexture(g.TEXTURE_2D, colTex);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, g.RGBA, g.UNSIGNED_BYTE, logo.canvas);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    g.generateMipmap(g.TEXTURE_2D);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    hasLogo = true;
  }

  function render(frame: LiquidGlassFrame, w: number, h: number, tilePx: number, cx = w / 2, cy = h / 2) {
    if (!hasLogo) return;
    g.viewport(0, 0, w, h);
    g.uniform2f(U.uCenter ?? null, cx, cy);
    g.uniform1f(U.uTile ?? null, tilePx);
    g.uniform1f(U.uTexSize ?? null, TEX);
    g.uniform1f(U.uBoxFrac ?? null, BOX);
    for (const k of FRAME_KEYS) {
      const v = frame[k];
      if (typeof v === "number" && U[k]) g.uniform1f(U[k], v);
    }
    g.uniform3fv(U.uBg ?? null, frame.uBg);
    g.uniform3fv(U.uPlateCol ?? null, frame.uPlateCol);
    g.uniform3fv(U.uLogoCol ?? null, frame.uLogoCol);
    g.uniform2fv(U.uLogoOff ?? null, frame.uLogoOff);
    g.drawArrays(g.TRIANGLES, 0, 3);
  }

  function dispose() {
    const ext = g.getExtension("WEBGL_lose_context");
    if (ext) ext.loseContext();
  }
  return { setLogo, render, dispose };
}

const TAIL = 0.95;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const hexToRgb = (h: string): number[] => {
  const v = parseInt(h.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};
const luminance = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function spring(t: number, response: number, damping: number): number {
  if (t <= 0) return 0;
  const w = (2 * Math.PI) / response;
  if (damping >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + ((damping * w) / wd) * Math.sin(wd * t));
}

const reachCache = new Map<string, number>();
function timeToReach(level: number, response: number, damping: number): number {
  const key = `${level}/${response}/${damping}`;
  const cached = reachCache.get(key);
  if (cached !== undefined) return cached;
  let lo = 0;
  let hi = 3;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (spring(mid, response, damping) < level) lo = mid;
    else hi = mid;
  }
  reachCache.set(key, hi);
  return hi;
}

export function liquidGlassEndTime(P: LiquidGlassParams): number {
  return P.present + TAIL;
}

export function liquidGlassFrameAt(T: number, P: LiquidGlassParams): LiquidGlassFrame {
  const tx = P.present;
  const damping = 1 - P.bounce;
  const grow = spring(T + 0.01, P.response, damping);
  const tl = timeToReach(0.85, P.response, damping) - 0.01;
  const tm = timeToReach(0.92, P.response, damping) - 0.01;
  const morph = spring(T - tm, 0.3, 1);
  const drop = 1 - smooth(0.05, 1, morph);
  const appear = smooth(0, 0.06, T);
  const drift = P.drift * spring(T - 0.25, 1.5, 1);
  const zoomIn = spring(T, 0.7, 1);
  const settle = spring(T - 0.4, 1.6, 1);
  const exit = spring(T - tx, 0.8, 1);
  const release = spring(T - tx - 0.05, 0.5, 1);
  const dome = 0.15 * P.bulge * (1 - smooth(0.4, 0.95, grow));
  const view = (1 + (P.startZoom - 1) * (1 - zoomIn)) * (1 - 0.045 * settle) * mix(1, P.finalScale, exit);
  const bandW = mix(P.bevelWidth, Math.max(P.bevelWidth, 0.4), drop);
  const plateScale = mix(P.startSize, 1, grow) * (1 + drift) * (1 + 0.14 * release);
  const light = luminance(hexToRgb(P.background)) > 0.5 ? 1 : 0;
  return {
    uPlateScale: plateScale,
    uShapeN: mix(2, P.corner, morph),
    uCornerN: P.corner,
    uOptics: 1 - smooth(0.55, 1, release),
    uPlateAlpha: appear * (1 - smooth(0.45, 1, release)),
    uLogoHalf: P.logoScale * view,
    uLogoOff: [0, 0],
    uBold: P.swell * 0.03 * (1 - zoomIn),
    uBlur: P.focus * 0.05 * (1 - smooth(0.3, 0.95, grow)),
    uFrost: P.focus * (1 - smooth(0.5, 0.95, grow)),
    uPinch: 0.38 * P.stretch * smooth(0.1, 0.9, morph) * smooth(0.75, 0.97, zoomIn),
    uTilt: P.tilt,
    uDome: dome,
    uDrop: drop,
    uRim: 1 + 0.8 * drop,
    uHalo: P.halo * (0.5 + 0.5 * drop),
    uShadow: P.shadow * smooth(0.45, 0.8, grow) * (1 - smooth(0, 0.3, morph)),
    uGhost: smooth(0, 0.03, T) * (1 - smooth(0.04, 0.08, T)),
    uRipR: 1 + 0.9 * Math.max(0, T - tl),
    uRipA: P.ripple * smooth(tl, tl + 0.06, T) * Math.exp(-Math.max(0, T - tl) / 0.5),
    uBare: smooth(tx - 0.2, tx, T),
    uReach: bandW * plateScale,
    uCornerPull: P.cornerPull,
    uStreak: P.edgeSmear,
    uWiden: P.cornerWidth,
    uSlab: 0.3 * P.opticalDepth,
    uEtaSpread: 0.06,
    uFocus: P.cornerFocus,
    uFocusK: 1,
    uFocusSplit: 0.056 * P.glow,
    uRimLine: 0.09,
    uCornerOn: smooth(0.35, 1, morph),
    uGlow: 0.012 * P.glow,
    uFaceDisp: 0.012 * P.dispersion,
    uVivid: 0.85,
    uDissolve: release,
    uDepth: P.opticalDepth,
    uDisp: P.dispersion,
    uDouble: P.doubleBevel,
    uBevelW: bandW * (1 - release),
    uSpec: P.specular,
    uIconPlate: P.iconPlate ? 1 : 0,
    uUseColor: P.originalColors ? 1 : 0,
    uLightScene: light,
    uBg: hexToRgb(P.background),
    uPlateCol: hexToRgb(P.plateColor),
    uLogoCol: hexToRgb(P.logoColor),
  };
}

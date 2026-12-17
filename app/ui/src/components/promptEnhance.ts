// Prompt-enhance micro-interactions — local-only helpers so the UI never
// fetches a CDN asset or depends on a component registry at runtime.

export function tokenizeStreamText(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === "\n" || ch === " " || ch === "\t") {
      tokens.push(ch);
      i++;
      continue;
    }
    if (/[\u3400-\u9fff]/.test(ch)) {
      let chunk = ch;
      i++;
      if (i < text.length && /[\u3400-\u9fff]/.test(text.charAt(i))) {
        chunk += text.charAt(i);
        i++;
      }
      tokens.push(chunk);
      continue;
    }
    const m = /^[A-Za-z0-9_./:#-]+/.exec(text.slice(i));
    if (m) {
      tokens.push(m[0]);
      i += m[0].length;
      continue;
    }
    tokens.push(ch);
    i++;
  }
  return tokens;
}

const PALETTE_DARK = ["#ffbe1a", "#3d7bff", "#ff7a1a", "#34c759", "#d77bf2", "#ffffff"];
const PALETTE_LIGHT = ["#ff9f1a", "#2f6fec", "#e24a6e", "#1f9d55", "#8b5cf6", "#202124"];

export function burstEnhanceParticles(btn: HTMLElement | null, light: boolean): void {
  if (!btn) return;
  const rect = btn.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const layer = document.createElement("div");
  layer.className = "enhance-burst-layer";
  const palette = light ? PALETTE_LIGHT : PALETTE_DARK;
  const ring = document.createElement("span");
  ring.className = "enhance-burst-ring";
  ring.style.setProperty("--x", `${cx}px`);
  ring.style.setProperty("--y", `${cy}px`);
  ring.style.setProperty("--ring-color", light ? "rgba(32,33,36,.3)" : "rgba(255,255,255,.35)");
  layer.appendChild(ring);
  const count = 18;
  for (let i = 0; i < count; i++) {
    const p = document.createElement("span");
    p.className = `enhance-particle${i % 3 === 0 ? " is-star" : ""}`;
    const ang = (Math.PI * 2 * i) / count + (Math.random() * 0.42 - 0.21);
    const dist = 20 + Math.random() * 24;
    const size = (i % 4 === 0 ? 4.8 : 2.8) + Math.random() * 1.6;
    p.style.setProperty("--x", `${cx}px`);
    p.style.setProperty("--y", `${cy}px`);
    p.style.setProperty("--dx", `${(Math.cos(ang) * dist).toFixed(1)}px`);
    p.style.setProperty("--dy", `${(Math.sin(ang) * dist).toFixed(1)}px`);
    p.style.setProperty("--size", `${size.toFixed(1)}px`);
    p.style.setProperty("--color", palette[i % palette.length]);
    p.style.setProperty("--dur", `${(480 + Math.random() * 260).toFixed(0)}ms`);
    p.style.setProperty("--delay", `${(Math.random() * 28).toFixed(0)}ms`);
    p.style.setProperty("--rot", `${(Math.random() * 220 - 110).toFixed(0)}deg`);
    p.style.setProperty("--end-scale", `${(0.35 + Math.random() * 0.3).toFixed(2)}`);
    layer.appendChild(p);
  }
  document.body.appendChild(layer);
  btn.classList.remove("is-burst");
  void btn.offsetWidth;
  btn.classList.add("is-burst");
  window.setTimeout(() => {
    btn.classList.remove("is-burst");
    layer.remove();
  }, 900);
}

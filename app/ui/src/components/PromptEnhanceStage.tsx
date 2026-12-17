// PromptEnhanceStage — loading dots → streaming text. Loading uses the exact
// jakobhoeg/shadcn-chat MessageLoading SVG (three bouncing circles); streaming
// reveals the enhanced prompt in word/chunk spans with a trailing caret,
// mirroring theshanelevine/streaming-text's visible generation process.
import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { tokenizeStreamText } from "./promptEnhance";

const MSG_LOADING_SVG = (
  <svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <circle cx="4" cy="12" r="2" fill="currentColor">
      <animate id="spinner_qFRN" begin="0;spinner_OcgL.end+0.25s" attributeName="cy" calcMode="spline" dur="0.6s" values="12;6;12" keySplines=".33,.66,.66,1;.33,0,.66,.33" />
    </circle>
    <circle cx="12" cy="12" r="2" fill="currentColor">
      <animate begin="spinner_qFRN.begin+0.1s" attributeName="cy" calcMode="spline" dur="0.6s" values="12;6;12" keySplines=".33,.66,.66,1;.33,0,.66,.33" />
    </circle>
    <circle cx="20" cy="12" r="2" fill="currentColor">
      <animate id="spinner_OcgL" begin="spinner_qFRN.begin+0.2s" attributeName="cy" calcMode="spline" dur="0.6s" values="12;6;12" keySplines=".33,.66,.66,1;.33,0,.66,.33" />
    </circle>
  </svg>
);

export function EnhanceIcon() {
  return (
    <svg className="enhance-ico" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">
      <path d="m706-706-70-32q-6-3-8.5-8t-2.5-10q0-5 2.5-10t8.5-8l70-32 32-70q3-6 8-9t10-3q5 0 10 3t8 9l32 70 70 32q6 3 9 8t3 10q0 5-3 10t-9 8l-70 32-32 70q-3 6-8 8.5t-10 2.5q-5 0-10-2.5t-8-8.5l-32-70ZM260-380l-160-73q-9-4-13-11.5T83-480q0-8 4-15.5t13-11.5l160-73 73-160q4-9 11.5-13t15.5-4q8 0 15.5 4t11.5 13l73 160 160 73q9 4 13 11.5t4 15.5q0 8-4 15.5T620-453l-160 73-73 160q-4 9-11.5 13t-15.5 4q-8 0-15.5-4T333-220l-73-160Zm100 26 40-86 86-40-86-40-40-86-40 86-86 40 86 40 40 86Zm350 204-70-32q-6-3-9-8t-3-10q0-5 3-10t9-8l70-32 32-70q3-6 8-9t10-3q5 0 10 3t8 9l32 70 70 32q6 3 9 8t3 10q0 5-3 10t-9 8l-70 32-32 70q-3 6-8 9t-10 3q-5 0-10-3t-8-9l-32-70ZM360-480Z" />
    </svg>
  );
}

interface Props {
  phase: "loading" | "streaming";
  text?: string;
  onComplete: () => void;
}

export function PromptEnhanceStage({ phase, text, onComplete }: Props) {
  const t = useT();
  const tokens = useMemo(() => (phase === "streaming" ? tokenizeStreamText(text ?? "") : []), [phase, text]);
  const [count, setCount] = useState(0);
  const completeRef = useRef(onComplete);
  completeRef.current = onComplete;

  useEffect(() => {
    setCount(0);
    if (phase !== "streaming") return;
    if (tokens.length === 0) {
      const done = window.setTimeout(() => completeRef.current(), 420);
      return () => window.clearTimeout(done);
    }
    let i = 0;
    let done = 0;
    const timer = window.setInterval(() => {
      i += 1;
      setCount(i);
      if (i >= tokens.length) {
        window.clearInterval(timer);
        done = window.setTimeout(() => completeRef.current(), 420);
      }
    }, 34);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(done);
    };
  }, [phase, tokens]);

  if (phase === "loading") {
    return (
      <div className="enhance-stage" data-phase="loading">
        <div className="message-loading" role="status" aria-label={t("正在增强提示词")}>
          {MSG_LOADING_SVG}
        </div>
      </div>
    );
  }

  return (
    <div className="enhance-stage" data-phase="streaming">
      <p className="streaming-generated" data-testid="enhance-streaming">
        {tokens.slice(0, count).map((tok, i) => (
          <span key={i} className="stream-word">{tok}</span>
        ))}
        {count < tokens.length ? <span className="stream-caret" /> : null}
      </p>
    </div>
  );
}

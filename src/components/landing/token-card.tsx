"use client";

import { useState, type CSSProperties } from "react";
import { copyText } from "@/components/code";

const LINK = "flex h-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full px-6 text-base sm:flex-1 font-medium transition-colors";

const Arrow = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 fill-none stroke-current" strokeWidth="1.8" aria-hidden="true">
    <path d="M4.5 11.5 11.5 4.5M5.5 4.5h6v6" />
  </svg>
);

/** The outline: a row of dots with two lights running around it, always opposite each other. */
function Outline() {
  const box = { x: 4, y: 4, rx: 24, className: "token-box" };
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full fill-none" aria-hidden="true">
      <mask id="token-run" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
        {[4, 8, 12, 16, 20].map((l) => (
          <rect key={l} {...box} pathLength={100} stroke="#fff" strokeOpacity={0.36} strokeWidth={12} strokeDasharray={`${l} ${50 - l}`} className="token-box token-run" style={{ "--l": `${l}px` } as CSSProperties} />
        ))}
      </mask>
      <rect {...box} strokeWidth={2.6} strokeLinecap="round" strokeDasharray="0 8" className="token-box stroke-[#9aa3f5]" />
      <g mask="url(#token-run)">
        <rect {...box} strokeWidth={6.4} strokeLinecap="round" strokeDasharray="0 8" className="token-box stroke-toll" />
      </g>
    </svg>
  );
}

/** The token's contract address, to copy, with its explorer and launch pages. */
export function TokenCard({ address, symbol, explorerUrl, launchUrl }: { address: string; symbol?: string; explorerUrl: string; launchUrl?: string }) {
  const [label, setLabel] = useState("Copy");

  return (
    <div className="relative rounded-[28px] bg-white p-6 sm:p-8">
      <Outline />
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm font-semibold">{symbol ? `$${symbol} contract address` : "Contract address"}</p>
        <button
          type="button"
          onClick={async () => {
            setLabel((await copyText(address)) ? "Copied" : "Copy by hand");
            setTimeout(() => setLabel("Copy"), 1600);
          }}
          className="h-9 cursor-pointer rounded-full border border-line-strong px-4 text-sm font-medium transition-colors hover:border-muted hover:bg-raised"
        >
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <p className="mt-3 select-all break-all font-mono text-base leading-relaxed sm:text-lg">{address}</p>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <a href={explorerUrl} target="_blank" rel="noopener" className={`${LINK} bg-toll text-ink hover:bg-fg`}>
          Live on Base <Arrow />
        </a>
        {launchUrl && (
          <a href={launchUrl} target="_blank" rel="noopener" className={`${LINK} border border-line-strong hover:border-muted hover:bg-raised`}>
            Launched on Clanker <Arrow />
          </a>
        )}
      </div>
    </div>
  );
}

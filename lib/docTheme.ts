import type { jsPDF } from "jspdf";

// Shared brand palette for exported/printed documents (Excel, PDF, print view).
// Fixed light-theme hex values — exports are printed on paper, so they never follow dark mode.

// jsPDF's setTextColor/setDrawColor/setFillColor need an (r,g,b) triplet, not a hex string —
// every PDF route converts DOC_THEME's hex values through this exact function, so they can never
// drift into slightly different color-parsing logic from one route to the next.
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const DOC_COLORS: Record<string, string> = {
  "var(--brand)": "#0E7C6B",
  "var(--brand-2)": "#0A5D50",
  "var(--good)": "#16A34A",
  "var(--warn)": "#C77300",
  "var(--crit)": "#DC2626",
  "var(--cdf)": "#7C5CE0",
};

export function docColor(cssVar: string): string {
  return DOC_COLORS[cssVar] ?? "#0E7C6B";
}

export const DOC_THEME = {
  brand: "#0E7C6B",
  brandDark: "#0A5D50",
  text: "#131C1A",
  muted: "#69766F",
  border: "#E6EAE8",
  bandFill: "#F1F8F6",
};

// Draws " · "-joined composite currency text (e.g. "CDF -150,000 · USD 200") as independently
// colored lines instead of one color for the whole cell — each currency's own sign decides its
// own color. Replicates jspdf-autotable's own autoTableText positioning (its
// src/autoTableText.ts — anchor from Cell.getTextPos(), same top-align/valign/line-height math)
// so these manually-drawn lines land exactly where the library would draw them itself. Shared so
// this isn't reimplemented (and can't drift) across every PDF route that needs it.
export function drawColoredCompositeLines(
  doc: jsPDF,
  pos: { x: number; y: number },
  styles: { halign?: string; valign?: string },
  lines: { text: string; negative: boolean }[],
  critColor: string,
  normalColor: string,
) {
  const PHYSICAL_LINE_HEIGHT = 1.15;
  const k = doc.internal.scaleFactor;
  const fontSize = doc.getFontSize() / k;
  const lineHeightFactor = doc.getLineHeightFactor ? doc.getLineHeightFactor() : PHYSICAL_LINE_HEIGHT;
  const lineHeight = fontSize * lineHeightFactor;
  let y = pos.y + fontSize * (2 - PHYSICAL_LINE_HEIGHT);
  if (styles.valign === "middle") y -= (lines.length / 2) * lineHeight;
  else if (styles.valign === "bottom") y -= lines.length * lineHeight;
  for (const line of lines) {
    doc.setTextColor(line.negative ? critColor : normalColor);
    let x = pos.x;
    if (styles.halign === "right" || styles.halign === "center") {
      const alignSize = styles.halign === "center" ? fontSize * 0.5 : fontSize;
      x = pos.x - doc.getStringUnitWidth(line.text) * alignSize;
    }
    doc.text(line.text, x, y);
    y += lineHeight;
  }
}

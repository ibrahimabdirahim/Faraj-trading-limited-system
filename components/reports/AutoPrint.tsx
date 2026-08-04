"use client";
import { useEffect } from "react";

export default function AutoPrint() {
  useEffect(() => {
    // recharts' ResponsiveContainer needs a ResizeObserver layout pass to size each chart's SVG
    // before it can render — with now up to 4 charts on a report (see buildChartSpecs), 300ms
    // was occasionally not enough and could print a report with blank chart cards.
    const t = setTimeout(() => window.print(), 600);
    return () => clearTimeout(t);
  }, []);
  return null;
}

import type { Metadata } from "next";

// 2026-09-19 "Public Software Landing Page + Private Internal System" — every /print/* route is
// a private, authenticated document view (each page does its own getCurrentUser() + redirect
// check, since none of them sit under app/(app)/layout.tsx's shared guard) and must never appear
// in search results.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return children;
}

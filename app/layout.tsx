import type { Metadata, Viewport } from "next";
import "./globals.css";
import ServiceWorkerRegistration from "@/components/shared/ServiceWorkerRegistration";
import ViewportVars from "@/components/shared/ViewportVars";

// PWA / installed-app metadata (2026-09-23 "Cross-platform mobile app experience"). One Next.js
// app, one shell: the manifest (public/site.webmanifest) makes Faraj OS installable on Android
// and iOS; `appleWebApp` is what lets an iPhone "Add to Home Screen" launch standalone (no Safari
// chrome) with a translucent status bar so the shell can pad itself with env(safe-area-inset-*)
// (see the ≤768px block in globals.css); `viewportFit: "cover"` is what makes those env() values
// non-zero on notched phones. No JavaScript touches browser chrome anywhere.
export const metadata: Metadata = {
  title: "Faraj OS — Business Operating System",
  description: "Business management platform for Faraj Trading Limited",
  applicationName: "Faraj OS",
  appleWebApp: { capable: true, title: "Faraj OS", statusBarStyle: "black-translucent" },
  formatDetection: { telephone: false, email: false, address: false },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon.png", type: "image/png", sizes: "512x512" },
      { url: "/android-chrome-192x192.png", type: "image/png", sizes: "192x192" },
      { url: "/android-chrome-512x512.png", type: "image/png", sizes: "512x512" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  manifest: "/site.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // No maximumScale / userScalable lock — pinch-zoom stays available (accessibility). Input
  // auto-zoom on iOS is avoided by the ≥16px mobile input font-size rule in globals.css instead.
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#0E7C6B" },
    { media: "(prefers-color-scheme: dark)", color: "#0A1120" },
  ],
};

const themeScript = `(function(){try{var t=localStorage.getItem('faraj-theme')||(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');document.documentElement.setAttribute('data-theme',t);}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}<ServiceWorkerRegistration /><ViewportVars /></body>
    </html>
  );
}

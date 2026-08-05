// Client-side image resize -> base64 data URL. Same technique as
// components/settings/LogoUpload.tsx (canvas draw + toDataURL), generalized with a
// configurable max dimension/format/quality since receipts are uploaded far more often than a
// company logo and shouldn't default to full-size lossless PNG.
"use client";

export function resizeToDataUrl(file: File, max = 800, mimeType = "image/jpeg", quality = 0.7): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      img.onerror = reject;
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL(mimeType, quality));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

// Plain base64 data-URL read, no compression — for file types a canvas can't resize (PDFs).
// Used alongside resizeToDataUrl for "Supporting Document" uploads that accept images OR PDFs
// (e.g. Monthly Branch Profit) — images still go through resizeToDataUrl for a much smaller
// payload; only non-image files fall back to this.
export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(file);
  });
}

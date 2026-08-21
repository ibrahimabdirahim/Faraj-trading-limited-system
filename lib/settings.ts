import { cache } from "react";
import { prisma } from "./db";

export type AppSettings = {
  companyName: string;
  companyLogo: string; // data: URI, empty if not set
  companyAddress: string;
  companyPhone: string;
  companyEmail: string;
  companyRegistrationNumber: string; // optional — omitted from report headers when empty
  companyTaxNumber: string; // optional — omitted from report headers when empty
  companyTimezone: string; // IANA zone — see lib/timezone.ts, the single source every displayed timestamp resolves through
  fxRate: number; // 1 USD = fxRate CDF
  primaryCurrency: "CDF" | "USD";
  rounding: string;
};

const DEFAULTS: AppSettings = {
  companyName: "Faraj Trading Limited",
  companyLogo: "",
  companyAddress: "",
  companyPhone: "",
  companyEmail: "",
  companyRegistrationNumber: "",
  companyTaxNumber: "",
  // Kept as a literal here (not imported from lib/timezone.ts) to avoid a circular import —
  // that file imports getSettings from this one. lib/timezone.ts's own DEFAULT_TIMEZONE const
  // is the same value; if the company default timezone ever changes, update both.
  companyTimezone: "Africa/Lubumbashi",
  fxRate: 2850,
  primaryCurrency: "CDF",
  rounding: "100",
};

// Memoized per request — the app layout and the page it wraps both need these on almost
// every request, and the underlying table never changes mid-request, so re-querying it a
// second time in the same request is pure waste.
export const getSettings = cache(async (): Promise<AppSettings> => {
  const rows = await prisma.setting.findMany();
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    companyName: map.companyName ?? DEFAULTS.companyName,
    companyLogo: map.companyLogo ?? DEFAULTS.companyLogo,
    companyAddress: map.companyAddress ?? DEFAULTS.companyAddress,
    companyPhone: map.companyPhone ?? DEFAULTS.companyPhone,
    companyEmail: map.companyEmail ?? DEFAULTS.companyEmail,
    companyRegistrationNumber: map.companyRegistrationNumber ?? DEFAULTS.companyRegistrationNumber,
    companyTaxNumber: map.companyTaxNumber ?? DEFAULTS.companyTaxNumber,
    companyTimezone: map.companyTimezone || DEFAULTS.companyTimezone,
    fxRate: map.fxRate ? Number(map.fxRate) : DEFAULTS.fxRate,
    primaryCurrency: (map.primaryCurrency as "CDF" | "USD") ?? DEFAULTS.primaryCurrency,
    rounding: map.rounding ?? DEFAULTS.rounding,
  };
});

export async function setSetting(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
}

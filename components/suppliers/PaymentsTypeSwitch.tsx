"use client";
import { useState } from "react";

// The in-page Supplier Payments / Declarer Payments switcher (§1 of the 2026-09-12 Declarer
// Payment UI spec) — deliberately NOT a new top-level entry in SupplierTabs.tsx, which is a
// different, higher-level tab list (Supplier List | Declarers | Goods Received | Purchases |
// Payments | Goods Settlement | Reports). This lives entirely inside the existing "Payments" tab,
// switching which form+table pair is shown without ever mixing the two payment kinds together.
export default function PaymentsTypeSwitch({ supplierAction, declarerAction, supplierPanel, declarerPanel }: {
  supplierAction: React.ReactNode; declarerAction: React.ReactNode; supplierPanel: React.ReactNode; declarerPanel: React.ReactNode;
}) {
  const [tab, setTab] = useState<"supplier" | "declarer">("supplier");
  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
        <div className="seg" style={{ width: "fit-content" }}>
          <button type="button" className={tab === "supplier" ? "on" : ""} onClick={() => setTab("supplier")}>Supplier Payments</button>
          <button type="button" className={tab === "declarer" ? "on" : ""} onClick={() => setTab("declarer")}>Declarer Payments</button>
        </div>
        {/* ONE group, so however many buttons an action slot holds they sit together on the right
            (gap 9px, same as .head-actions) — never spread apart as separate children of the
            space-between row above. Wraps as a unit on a narrow screen. */}
        <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
          {tab === "supplier" ? supplierAction : declarerAction}
        </div>
      </div>
      <div hidden={tab !== "supplier"}>{supplierPanel}</div>
      <div hidden={tab !== "declarer"}>{declarerPanel}</div>
    </>
  );
}

"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { approveCurrencyConversion } from "@/app/actions";
import { money } from "@/lib/format";

export default function ApproveConversionButton({ id, amount, currency }: { id: string; amount: number; currency: "CDF" | "USD" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    const res = await approveCurrencyConversion(id);
    setBusy(false);
    if (res.ok) {
      toast("Conversion approved", `${money(amount, currency)} now counted in Available Cash`);
      router.refresh();
    } else toast("Could not approve", res.error ?? "Please try again.", "err");
  }

  return (
    <button className="icon-btn" title="Approve conversion" aria-label="Approve conversion" disabled={busy} onClick={doApprove}>
      <Icon name="check" size={15} />
    </button>
  );
}

"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { approveCurrencyConversion } from "@/app/actions";
import { money } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export default function ApproveConversionButton({
  id, sourceAmount, sourceCurrency, destAmount, destCurrency,
}: {
  id: string; sourceAmount: number; sourceCurrency: "CDF" | "USD"; destAmount: number; destCurrency: "CDF" | "USD";
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveCurrencyConversion(id);
      if (res.ok) {
        toast("Conversion approved", `${money(sourceAmount, sourceCurrency)} deducted, ${money(destAmount, destCurrency)} added to Available Cash`);
        router.refresh();
      } else toast("Could not approve", res.error ?? "Please try again.", "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button className="icon-btn" title="Approve conversion" aria-label="Approve conversion" disabled={busy} onClick={doApprove}>
      <Icon name="check" size={15} />
    </button>
  );
}

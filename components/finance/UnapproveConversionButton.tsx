"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { unapproveCurrencyConversion } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export default function UnapproveConversionButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function doUnapprove() {
    setBusy(true);
    try {
      const res = await unapproveCurrencyConversion(id);
      if (res.ok) {
        toast("Conversion unapproved", "Removed from Available Cash until re-approved — edit or delete is now available.");
        router.refresh();
      } else toast("Could not unapprove", res.error ?? "Please try again.", "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}>
      <Icon name="unlock" size={15} />
    </button>
  );
}

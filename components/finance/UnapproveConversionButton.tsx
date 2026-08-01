"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { unapproveCurrencyConversion } from "@/app/actions";

export default function UnapproveConversionButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function doUnapprove() {
    setBusy(true);
    const res = await unapproveCurrencyConversion(id);
    setBusy(false);
    if (res.ok) {
      toast("Conversion unapproved", "Removed from Available Cash until re-approved — edit or delete is now available.");
      router.refresh();
    } else toast("Could not unapprove", res.error ?? "Please try again.", "err");
  }

  return (
    <button className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}>
      <Icon name="unlock" size={15} />
    </button>
  );
}

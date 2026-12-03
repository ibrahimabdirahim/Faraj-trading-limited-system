"use client";
import { useEffect, useState } from "react";
import { getPaidByBranchOptionsAction } from "@/app/actions";
import BranchSelector from "@/components/shared/BranchSelector";

// "Paid by branch (optional)" — the same rule every branch-paid payment follows (2026-12-03): a branch selected = paid with THAT branch's own money (once approved it reduces the branch's
// outstanding balance and Available Cash does not change); none = company cash. The branches are the caller's own branch access (getPaidByBranchOptionsAction — the same query the Expenses pages run),
// loaded once, unless the page already holds that list and hands it in (`branches`). The control itself is the shared BranchSelector.
export default function PaidByBranchField({ value, onChange, label, disabled, branches: given }: { value: string; onChange: (id: string) => void; label?: string; disabled?: boolean; branches?: { id: string; name: string }[] }) {
  const [loaded, setLoaded] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (given) return;
    let cancelled = false;
    getPaidByBranchOptionsAction().then((b) => { if (!cancelled) setLoaded(b); }).catch(() => { if (!cancelled) { setLoaded([]); setError("Branches could not be loaded — company cash stays selected."); } });
    return () => { cancelled = true; };
  }, [given]);
  const branches = given ?? loaded ?? [];
  return <BranchSelector branches={branches} value={value} onChange={onChange} label={label} disabled={disabled} loading={!given && loaded === null} error={error} />;
}

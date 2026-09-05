import Link from "next/link";
import { checkPageAccess } from "@/lib/permissions";
import { getDeletedDeclarations } from "@/app/actions";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import DeclarationsTrashTable from "@/components/suppliers/DeclarationsTrashTable";

export const dynamic = "force-dynamic";

// A Declaration is only ever soft-deleted when it has real linked history (goods receipts or
// payments) — see deleteDeclaration's own comment in app/actions.ts. Every other read path filters
// `deletedAt: null`, so without this page a declaration reaching this state had zero UI path at
// all. Restore-only (no permanent-delete): "Do NOT hard-delete historical declarations."
export default async function DeclarationsTrashPage() {
  const { allowed } = await checkPageAccess("suppliers", "delete");
  if (!allowed) return <AccessDenied module="the Declarations Trash" />;
  const rows = await getDeletedDeclarations();

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Declarations Trash</div>
          <div className="page-sub">Deleted declarations that had linked goods receipts or payments — restore them to bring them back</div>
        </div>
        <div className="head-actions">
          <Link href="/suppliers/declarations" className="btn"><Icon name="file" className="ico" size={15} />Back to Declarations</Link>
        </div>
      </div>
      <DeclarationsTrashTable rows={rows} />
    </>
  );
}

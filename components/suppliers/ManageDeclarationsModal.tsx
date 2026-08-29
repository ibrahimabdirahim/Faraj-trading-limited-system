"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclaration } from "@/app/actions";
import { fmtDate, money } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";

export type DeclarationOption = { id: string; declarationNumber: string; date: Date; reference: string; currency: string; totalAmount: number; paid: number; outstanding: number };
export type DeclarableLine = { productId: string; productName: string; declarationId: string };
type Group = { key: string; declarationId: string | null };

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// One shared checkbox-per-group screen for assigning EVERY product line in the current Goods
// Received to at most one Declaration (or none) — pulled out of the main form specifically so
// that form stays a plain product/quantity list for the common case (no declarations involved
// at all), matching how a non-technical user actually thinks about it: "add the goods, THEN
// optionally sort out which ones have paperwork." Nothing here talks to the server except
// creating a brand-new Declaration (same immediate-save behavior, and the same warning, as
// before) — the actual line-to-declaration assignment is just local state until "Save
// Declarations" hands it back to the parent form, which is the only thing that ever calls
// createGoodsReceipt/updateGoodsReceipt.
export default function ManageDeclarationsModal({
  lines, supplierId, declarations, declarationsLoading, onDeclarationCreated, onSave, onClose,
}: {
  lines: DeclarableLine[]; // only entries with a resolved productId are ever shown/assignable
  supplierId: string;
  declarations: DeclarationOption[] | null; // null = still loading
  declarationsLoading: boolean;
  onDeclarationCreated: (d: DeclarationOption) => void;
  onSave: (declarationIdByLine: string[]) => void; // parallel to the `lines` array passed in
  onClose: () => void;
}) {
  const validLines = lines.map((l, i) => ({ ...l, index: i })).filter((l) => l.productId);

  const [draftIds, setDraftIds] = useState<string[]>(lines.map((l) => l.declarationId));
  const [groups, setGroups] = useState<Group[]>(() => {
    const seen = new Set<string>();
    const out: Group[] = [];
    for (const l of lines) {
      if (l.declarationId && !seen.has(l.declarationId)) { seen.add(l.declarationId); out.push({ key: l.declarationId, declarationId: l.declarationId }); }
    }
    return out;
  });
  const [creatingForGroup, setCreatingForGroup] = useState<string | null>(null);
  const [newDeclNumber, setNewDeclNumber] = useState("");
  const [newDeclDate, setNewDeclDate] = useState(today());
  const [newDeclCurrency, setNewDeclCurrency] = useState("USD");
  const [newDeclTotal, setNewDeclTotal] = useState("");
  const [newDeclNotes, setNewDeclNotes] = useState("");
  const [creatingDecl, setCreatingDecl] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usedDeclarationIds = new Set(groups.map((g) => g.declarationId).filter((id): id is string => !!id));

  function addGroup() {
    setGroups((p) => [...p, { key: `__new_${Date.now()}_${p.length}`, declarationId: null }]);
  }

  function removeGroup(g: Group) {
    setGroups((p) => p.filter((x) => x.key !== g.key));
    if (g.declarationId) setDraftIds((p) => p.map((id) => (id === g.declarationId ? "" : id)));
    if (creatingForGroup === g.key) setCreatingForGroup(null);
  }

  function pickExistingForGroup(g: Group, declarationId: string) {
    setGroups((p) => p.map((x) => (x.key === g.key ? { ...x, declarationId } : x)));
    setCreatingForGroup(null);
  }

  function startCreatingForGroup(g: Group) {
    setNewDeclNumber(""); setNewDeclDate(today()); setNewDeclCurrency("USD"); setNewDeclTotal(""); setNewDeclNotes("");
    setError(null);
    setCreatingForGroup(g.key);
  }

  async function createDeclarationForGroup(g: Group) {
    setError(null);
    if (!newDeclNumber.trim()) { setError("Enter a declaration number."); return; }
    if (parseNum(newDeclTotal) <= 0) { setError("Total declaration amount must be greater than zero."); return; }
    setCreatingDecl(true);
    try {
      const res = await createDeclaration({
        declarationNumber: newDeclNumber.trim(), supplierId, date: newDeclDate, reference: "",
        currency: newDeclCurrency, totalAmount: parseNum(newDeclTotal), notes: newDeclNotes,
      });
      if (!res.ok || !res.id) { setError(res.error ?? "Could not create the declaration."); return; }
      const created: DeclarationOption = {
        id: res.id, declarationNumber: newDeclNumber.trim(), date: new Date(newDeclDate + "T00:00:00"),
        reference: "", currency: newDeclCurrency, totalAmount: parseNum(newDeclTotal), paid: 0, outstanding: parseNum(newDeclTotal),
      };
      onDeclarationCreated(created);
      setGroups((p) => p.map((x) => (x.key === g.key ? { ...x, declarationId: created.id } : x)));
      setCreatingForGroup(null);
      toast("Declaration created", created.declarationNumber);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      setError("Something went wrong creating the declaration. Please try again.");
    } finally {
      setCreatingDecl(false);
    }
  }

  function toggleLine(g: Group, lineIndex: number) {
    if (!g.declarationId) return; // pick or create a declaration for this group first
    setDraftIds((p) => p.map((id, j) => (j === lineIndex ? (id === g.declarationId ? "" : g.declarationId!) : id)));
  }

  const unassigned = validLines.filter((l) => !draftIds[l.index]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>Manage Declarations</h3>
          <button type="button" className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <p style={{ fontSize: 13, color: "var(--muted)", marginTop: -4, marginBottom: 4 }}>
            Select which products in this Goods Received transaction belong to a Declaration.
          </p>
          {validLines.length > 0 && (
            <p style={{ fontSize: 12, color: "var(--muted)", marginBottom: 16 }}>
              {validLines.length - unassigned.length} of {validLines.length} product{validLines.length === 1 ? "" : "s"} currently assigned to a declaration.
            </p>
          )}

          {validLines.length === 0 ? (
            <div className="notice"><Icon name="info" className="ico" size={18} /><div>Add at least one product first.</div></div>
          ) : (
            <>
              {groups.map((g, gi) => {
                const sel = declarations?.find((d) => d.id === g.declarationId) ?? null;
                const availableForSelect = (declarations ?? []).filter((d) => d.id === g.declarationId || !usedDeclarationIds.has(d.id));
                return (
                  <div key={g.key} className="card" style={{ padding: 12, marginBottom: 10, background: "var(--surface-2)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                      <div style={{ fontWeight: 650, fontSize: 12.5, letterSpacing: ".03em", color: "var(--muted)", textTransform: "uppercase" }}>Declaration {gi + 1}</div>
                      <button type="button" className="icon-btn" title="Remove this declaration from the transaction" aria-label="Remove declaration" onClick={() => removeGroup(g)}><Icon name="x" size={14} /></button>
                    </div>

                    {creatingForGroup !== g.key && (
                      declarationsLoading ? (
                        <div style={{ fontSize: 12, color: "var(--muted)" }}>Checking for open declarations…</div>
                      ) : (
                        <select
                          className="field"
                          value={g.declarationId ?? ""}
                          onChange={(e) => (e.target.value === "__new__" ? startCreatingForGroup(g) : pickExistingForGroup(g, e.target.value))}
                        >
                          <option value="" disabled>Select a declaration…</option>
                          {availableForSelect.map((d) => (
                            <option key={d.id} value={d.id}>{d.declarationNumber} · {fmtDate(d.date)} · Outstanding {money(d.outstanding, d.currency as "CDF" | "USD")}</option>
                          ))}
                          <option value="__new__">+ Create New Declaration…</option>
                        </select>
                      )
                    )}

                    {sel && creatingForGroup !== g.key && (
                      <div className="review-block" style={{ marginTop: 8 }}>
                        <div className="review-line"><span className="rl">Declaration #</span><span className="rv">{sel.declarationNumber}</span></div>
                        <div className="review-line"><span className="rl">Date</span><span className="rv">{fmtDate(sel.date)}</span></div>
                        <div className="review-line"><span className="rl">Total</span><span className="rv num">{money(sel.totalAmount, sel.currency as "CDF" | "USD")}</span></div>
                        <div className="review-line"><span className="rl">Paid</span><span className="rv num">{money(sel.paid, sel.currency as "CDF" | "USD")}</span></div>
                        <div className="review-line"><span className="rl">Outstanding</span><span className="rv num" style={{ fontWeight: 700 }}>{money(sel.outstanding, sel.currency as "CDF" | "USD")}</span></div>
                      </div>
                    )}

                    {creatingForGroup === g.key && (
                      <div className="card" style={{ padding: 10, marginTop: 8 }}>
                        <div className="field-row">
                          <div className="fg"><label className="field-label">Declaration Number</label>
                            <input className="field" placeholder="e.g. DEC-2026-001" value={newDeclNumber} onChange={(e) => setNewDeclNumber(e.target.value)} /></div>
                          <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                            <input type="date" className="field num" value={newDeclDate} onChange={(e) => setNewDeclDate(e.target.value)} /></div>
                        </div>
                        <div className="field-row">
                          <div className="fg"><label className="field-label">Currency</label>
                            <select className="field" value={newDeclCurrency} onChange={(e) => setNewDeclCurrency(e.target.value)}>
                              <option value="USD">USD</option><option value="CDF">CDF</option>
                            </select>
                          </div>
                          <div className="fg"><label className="field-label">Total Declaration Cost</label>
                            <div className="cur-input"><span className="pre">{newDeclCurrency === "USD" ? "$" : "FC"}</span>
                              <input className="num" inputMode="numeric" value={newDeclTotal} onChange={(e) => setNewDeclTotal(e.target.value)} placeholder="0" /></div>
                          </div>
                        </div>
                        <label className="field-label">Notes</label>
                        <textarea className="field" rows={2} value={newDeclNotes} onChange={(e) => setNewDeclNotes(e.target.value)} placeholder="Optional" />
                        <div className="notice" style={{ marginTop: 8 }}>
                          <Icon name="info" className="ico" size={16} />
                          <div>Creating this Declaration saves it immediately. If you cancel this Goods Received afterward, the Declaration stays saved and can still be used later.</div>
                        </div>
                        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                          <button type="button" className="btn" onClick={() => setCreatingForGroup(null)}>Cancel</button>
                          <div className="spacer" />
                          <button type="button" className="btn btn-primary" disabled={creatingDecl} onClick={() => createDeclarationForGroup(g)}>{creatingDecl ? "Creating…" : "Create Declaration"}</button>
                        </div>
                      </div>
                    )}

                    {g.declarationId && creatingForGroup !== g.key && (
                      <div style={{ marginTop: 10 }}>
                        <div className="field-label" style={{ marginBottom: 4 }}>Products covered by this Declaration</div>
                        {validLines.map((l) => (
                          <label key={l.index} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "4px 0", cursor: "pointer" }}>
                            <input type="checkbox" checked={draftIds[l.index] === g.declarationId} onChange={() => toggleLine(g, l.index)} />
                            {l.productName}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              <button type="button" className="add-line" onClick={addGroup}><Icon name="plus" size={15} stroke={2.2} />Add Another Declaration</button>

              <div style={{ marginTop: 16 }}>
                <div className="field-label" style={{ marginBottom: 4 }}>Products without Declaration</div>
                {unassigned.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--muted)" }}>None — every product is assigned to a declaration.</div>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    {unassigned.map((l) => <li key={l.index}>{l.productName}</li>)}
                  </ul>
                )}
              </div>
            </>
          )}
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <div className="spacer" />
          <button type="button" className="btn btn-primary" onClick={() => onSave(draftIds)}>Save Declarations</button>
        </div>
      </div>
    </div>
  );
}

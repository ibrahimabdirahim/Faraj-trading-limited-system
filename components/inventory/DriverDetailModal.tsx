"use client";
import Icon from "@/components/shared/Icon";

type Driver = { id: string; name: string; driverNo: string; status: string; notes: string };

// Read-only Driver detail view (2026-09-14 "open driver details from driver selection") — the ONE
// place a driver's full record is shown, reused by both DriversTable's own "View" action and the
// Declarer Dispatch form's "View full details" link, so there is never a second implementation.
// Shows only fields that actually exist on Driver (see that model's own schema comment) — no
// Phone/Vehicle fields are fabricated.
export default function DriverDetailModal({ driver, onClose }: { driver: Driver; onClose: () => void }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-head"><Icon name="users" size={20} stroke={2} /><h3>Driver Details</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Name</span><span className="rv">{driver.name}</span></div>
            <div className="review-line"><span className="rl">Driver No.</span><span className="rv">{driver.driverNo || "—"}</span></div>
            <div className="review-line"><span className="rl">Status</span><span className={`rv status ${driver.status === "Active" ? "approved" : "missing"}`}><i />{driver.status}</span></div>
          </div>
          <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
          <p style={{ fontSize: 13 }}>{driver.notes || "—"}</p>
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

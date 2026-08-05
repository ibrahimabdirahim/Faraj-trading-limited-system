"use client";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/shared/Icon";

// Reuses the `.search` class already styling the Topbar's global search box (app/globals.css)
// so every table's search bar looks the same as the app's one global search widget, instead of
// each table using a bare `.field` input with no icon (the pattern found across
// UsersTable/DailyReportsTable/ReportToolbar before this component existed).
export default function SearchInput({
  value, onChange, placeholder = "Search…", debounceMs = 250, width,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  debounceMs?: number;
  width?: number | string;
}) {
  const [local, setLocal] = useState(value);
  const [syncedValue, setSyncedValue] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Stay in sync if the parent resets `value` (e.g. a "Clear filters" action) — adjusting state
  // during render (not in an effect) per React's documented pattern for this, avoiding the
  // extra render+flash an effect-based sync would cause.
  if (value !== syncedValue) {
    setSyncedValue(value);
    setLocal(value);
  }

  function handleChange(next: string) {
    setLocal(next);
    setSyncedValue(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => onChange(next), debounceMs);
  }

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <div className="search" style={width ? { width } : undefined}>
      <Icon name="search" size={15} />
      <input
        type="text"
        value={local}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => handleChange(e.target.value)}
      />
    </div>
  );
}

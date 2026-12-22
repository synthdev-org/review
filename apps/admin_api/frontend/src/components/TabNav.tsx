// Tabs that are real URLs (not role=tablist): each is a link, the active one
// carries aria-current="page" and the tab bar style from ds.css.
import type { JSX } from "react";
import { NavLink } from "react-router-dom";

export interface TabItem {
  to: string;
  label: string;
  end?: boolean; // exact match, for the index tab
}

export function TabNav({ label, items }: { label: string; items: TabItem[] }): JSX.Element {
  return (
    <nav aria-label={label} className="ds-tabs">
      {items.map((t) => (
        <NavLink key={t.to} to={t.to} end={t.end}>{t.label}</NavLink>
      ))}
    </nav>
  );
}

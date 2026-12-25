// The CSS of the public city pages' zmanim (the .ch-zl-* classes): a day's name between its two arrows and the rows ZmanimRows
// draws (components/app-ui/ZmanimRows.tsx), spec docs/superpowers/specs/2026-10-30-public-zmanim-design.md §6.1. A plain module, so a
// server page can include it. The Mini App's own zmanim screen has its own (zman-screen-css.ts and src/lib/zman-levels/css.ts).

export const ZMANIM_SHEET_CSS = `
.ch-zl-nav {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-block: 12px 4px;
}
.ch-zl-date {
  flex: 1;
  min-inline-size: 0;
  text-align: center;
}
.ch-zl-day {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}
.ch-zl-day::first-letter {
  text-transform: uppercase;
}
.ch-zl-hebrew {
  margin: 2px 0 0;
  font-size: 14px;
  color: var(--ch-muted);
}
.ch-zl-rows {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
}
.ch-zl-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-block-size: 44px;
  padding-block: 6px;
  border-block-end: 1px solid var(--ch-separator);
}
.ch-zl-row:last-child {
  border-block-end: 0;
}
.ch-zl-name {
  flex: 1;
  min-inline-size: 0;
  font-size: 15px;
  line-height: 1.3;
}
.ch-zl-time {
  flex: none;
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ch-zl-row.is-key .ch-zl-name,
.ch-zl-row.is-key .ch-zl-time {
  color: var(--ch-accent);
  font-weight: 600;
}
.ch-zl-fast {
  display: block;
  color: var(--ch-accent);
  font-weight: 600;
}
.ch-zl-row.is-none .ch-zl-time {
  color: var(--ch-muted);
  font-weight: 400;
}
.ch-zl-hours {
  margin: 12px 0 0;
  font-size: 14px;
  color: var(--ch-muted);
}
`;

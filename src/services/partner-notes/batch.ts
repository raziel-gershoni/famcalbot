// The partner's note about a change to their calendar (docs/superpowers/specs/2026-12-08-partner-calendar-notes-design.md):
// what a change is, and how changes reach the sender. The event store's writes record a change here (capture.ts); a
// write inside withPartnerNoteBatch adds it to the batch, which sends one note per partner when it ends, and any other
// write's change is sent on its own at once. Nothing here is awaited by the write: a send runs on its own, and its
// failure is logged where it happens (send.ts).
//
// The batch and the sends in flight live on globalThis: the scheduler and the routes load this file in separate
// bundles (Next 16), and a batch started in one must be the one the store finds.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { NativeEvent } from '@prisma/client';
import { captureError } from '../../lib/error-capture';

export type ChangeVerb = 'added' | 'retimed' | 'removed';

/**
 * What a note line names: the item as the line words it (a series, a one-off, or one occurrence shaped as a one-off);
 * the series it is of, and whether the line is about all of it (`whole`: a one-off or a whole series, not one occurrence
 * or a part); and what its when goes on to say: "and the ones after" (a series removed from an occurrence on), "no
 * longer repeats" (a repeat stopped).
 */
export interface NoteItem {
  source: NativeEvent;
  seriesId: string;
  whole: boolean;
  tail?: 'andAfter' | 'noRepeat';
}

export interface PartnerChange {
  verb: ChangeVerb;
  item: NoteItem;
}

type Pending = Map<string, { writerId: number; partnerId: number; changes: PartnerChange[] }>;

type NotesState = { batches: AsyncLocalStorage<Pending>; inFlight: Set<Promise<void>> };
const state = ((globalThis as { __partnerNotes?: NotesState }).__partnerNotes ??= {
  batches: new AsyncLocalStorage<Pending>(),
  inFlight: new Set<Promise<void>>(),
});

/** Send one note on its own, never awaited by the write; a failure is logged and reported. */
function dispatch(writerId: number, partnerId: number, changes: PartnerChange[]): void {
  const sending = import('./send')
    .then((m) => m.sendPartnerNote(writerId, partnerId, changes))
    .catch((error) => {
      console.error(`[partner-note] user ${partnerId}: the note of ${changes.length} change(s) from user ${writerId} failed`);
      captureError(error, 'partner-note-send', { user_id: partnerId, writer_id: writerId, changes: changes.length }, 'warning');
    })
    .finally(() => {
      state.inFlight.delete(sending);
    });
  state.inFlight.add(sending);
}

/** A change the writer made to the partner's calendar: into the batch when one is open, else sent now. */
export function recordPartnerChange(writerId: number, partnerId: number, change: PartnerChange): void {
  const batch = state.batches.getStore();
  if (!batch) {
    dispatch(writerId, partnerId, [change]);
    return;
  }
  const key = `${writerId}>${partnerId}`;
  const entry = batch.get(key);
  // An item added and then taken back whole in the same batch (a move whose second half failed) was never there.
  if (entry && change.verb === 'removed' && change.item.whole) {
    const added = entry.changes.findIndex((c) => c.verb === 'added' && c.item.whole && c.item.seriesId === change.item.seriesId);
    if (added !== -1) {
      entry.changes.splice(added, 1);
      if (entry.changes.length === 0) batch.delete(key);
      return;
    }
  }
  if (entry) entry.changes.push(change);
  else batch.set(key, { writerId, partnerId, changes: [change] });
}

/**
 * Run `fn` with a batch open: every change its writes make to a partner's calendar is held, and when it ends (also when
 * it throws, for what was written before) each partner gets one note listing them. A batch inside a batch joins the
 * outer one.
 */
export async function withPartnerNoteBatch<T>(fn: () => Promise<T>): Promise<T> {
  if (state.batches.getStore()) return fn();
  const batch: Pending = new Map();
  try {
    return await state.batches.run(batch, fn);
  } finally {
    for (const { writerId, partnerId, changes } of batch.values()) dispatch(writerId, partnerId, changes);
  }
}

/** Every note sent so far has finished (for the smokes: a write's note is never awaited by the write). */
export async function partnerNotesSettled(): Promise<void> {
  while (state.inFlight.size > 0) await Promise.allSettled([...state.inFlight]);
}

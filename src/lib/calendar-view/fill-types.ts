// Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md): what the calendar home sends to
// POST /api/calendar/fill and what it answers. Type-only and client-safe, beside the editing API's types.
//
// Times are the editor's wall times (editor-types.ts): 'YYYY-MM-DDTHH:mm' for a timed item and 'YYYY-MM-DD' for an
// all-day one, whose end is its last day; a reminder's end is its start.

import type { ItemKind, RepeatSpec } from './editor-types';
import type { ZmanSpecValue } from './zman-spec';

/** The bot's limit for a forwarded message. */
export const FILL_TEXT_MAX = 2000;
/** Files in one read. */
export const FILL_FILES_MAX = 10;
/** Bytes of files in one read, together (the server's heap is 256 MB; photos are shrunk in the browser first). */
export const FILL_BYTES_MAX = 10 * 1024 * 1024;
/** The types the reader takes: the bot's photo and document types. */
export const FILL_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;
export const FILL_PDF_TYPE = 'application/pdf';

/** One item the reader found, as the editor's form takes it. */
export interface FillDraft {
  kind: ItemKind;
  title: string;
  location: string;
  notes: string;
  allDay: boolean;
  start: string;
  end: string;
  /** null: it doesn't repeat. */
  repeat: RepeatSpec | null;
  /** The calendar the model picked ('native:<cuid>' or a Google id), or null for the main one. Events only. */
  calendarId: string | null;
  /** A reminder by zman: its rule. */
  zmanSpec?: ZmanSpecValue;
  /**
   * A reminder by a zman with several opinions and none said: by zman, and the person picks the zman (never defaulted).
   * Its offset (minutes, negative before), and each opinion's zman with the day the reader found for it (its next time).
   */
  zmanToChoose?: { offsetMin: number; days: Record<string, string> };
}

/** A change to an existing item, as the editor's fields take it: only what the words changed. */
export interface FillPatch {
  title?: string;
  location?: string;
  allDay?: boolean;
  start?: string;
  end?: string;
}

/** What was left out of a read, said with its answer. */
export type FillNote = { kind: 'pdfTrimmed'; kept: number; total: number } | { kind: 'partsUnreadable' };

/** Why nothing came of a read. */
export type FillNone =
  | 'nothing'
  | 'noLast'
  | 'notFound'
  | 'noEvents'
  | 'several'
  | 'unavailableGoogle'
  | 'unavailableFamcal'
  | 'unplaced'
  | 'unreadablePdf'
  | 'unreadableFiles';

/** 200 { status: 'ok', ...FillAnswer }. */
export type FillAnswer =
  /** One or more new items; `unplaced` reminders could not be placed (their event or zman wasn't found). */
  | { kind: 'create'; items: FillDraft[]; unplaced: number; notes: FillNote[] }
  /** A change to the item with this key (ItemDTO.key). */
  | { kind: 'edit'; key: string; patch: FillPatch }
  /** A delete of the item with this key. */
  | { kind: 'delete'; key: string }
  | { kind: 'none'; reason: FillNone; unplaced?: number; notes?: FillNote[] };

/**
 * The other answers: 400 { error: 'invalid', field } (text, files), 403 { error: 'not_allowed' } (the plan, or nothing
 * the person can add to), 413 { error: 'too_large' }, 500 { error: 'failed' }; auth and the rate limit as every route.
 */
export type FillError = 'invalid' | 'not_allowed' | 'too_large' | 'failed';

/** One result of "Add all" (POST /api/calendar/items/batch), in the items' order: the editor's write answers. */
export type BatchItemResult = { status: 'ok'; key?: string } | { error: string; field?: string; reason?: string };

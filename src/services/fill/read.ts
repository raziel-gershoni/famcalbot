/**
 * Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md): the bot's readers for the calendar
 * home. Text alone is read as a forwarded message (processTextWithGemini, reminders the reader's own, resolved as the
 * bot resolves them); files are read as the bot reads photos and PDFs (processMediaWithGemini, a PDF trimmed by
 * preparePdf), with the text as their caption. Several new items, one, a change or a delete come back as the bot's
 * handlers would show them, in the editor's wall form; nothing is written here. The caller has checked the plan, the
 * calendar and the limits. No log line holds the text, a file, a title or a name.
 */

import type { UserConfig } from '../../types';
import type { CalendarAssignment } from '../../types';
import type { VoiceIntentResult } from '../event-parser';
import type { FillAnswer, FillNone, FillNote } from '../../lib/calendar-view/fill-types';
import { FILL_PDF_TYPE } from '../../lib/calendar-view/fill-types';
import { resolveUserTimezone } from '../../lib/timezone';
import { captureError } from '../../lib/error-capture';
import { getCalendarAssignmentsForUser } from '../calendar-provider';
import { processTextWithGemini } from '../forward-event/gemini-text';
import { processMediaWithGemini, MediaRejectedError, type MediaPart } from '../image-event/gemini-image';
import { preparePdf, PdfUnreadableError } from '../image-event/pdf';
import { dedupeIntents } from '../image-event/handler';
import { getReminderSupport } from '../native-reminders/support';
import { primaryIntent, reminderPromptContext, resolveReminderIntents } from '../native-reminders/resolve';
import { convertEditRequestToUpdates } from '../voice/event-resolution';
import { findIntentTarget, type IntentTargetError } from '../voice/intent-target';
import { isNativeCalendarId } from '../native-calendar/event-store';
import { famcalItemKey } from '../calendar-read/famcal';
import { googleKeyOf, parseAnyItemKey } from '../calendar-write/validate';
import { draftOf, editPatch } from './drafts';

/** One file as the browser sent it: a photo (already shrunk there) or a PDF. */
export interface FillFile {
  buffer: Buffer;
  mimeType: string;
}

export interface FillInput {
  text: string;
  files: FillFile[];
}

/** Why the event an edit or a delete names wasn't found, as the sheet words it. */
const NONE_OF: Record<IntentTargetError, FillNone> = {
  no_last: 'noLast',
  no_events_found: 'noEvents',
  multiple_matches: 'several',
  not_found: 'notFound',
  google_unavailable: 'unavailableGoogle',
  calendar_unavailable: 'unavailableFamcal',
};

/** Read what the person pasted or attached, for the calendar home. Throws only on a failure (the model, a read). */
export async function readFill(user: UserConfig, input: FillInput): Promise<FillAnswer> {
  const [calendars, timezone] = await Promise.all([getCalendarAssignmentsForUser(user), resolveUserTimezone(user)]);
  const language = user.language || 'en';
  return input.files.length > 0 ? readFiles(user, input, calendars, timezone, language) : readText(user, input.text, calendars, timezone, language);
}

/** Several new items, one, a change or a delete: the forwarded-message handler's choice, item for item. */
async function readText(user: UserConfig, text: string, calendars: CalendarAssignment[], timezone: string, language: string): Promise<FillAnswer> {
  // In forwarded text "me" is whoever wrote it, so the prompt names no partner and every reminder is the reader's own.
  const support = await getReminderSupport(user);
  const extraction = await processTextWithGemini(text, language, calendars, timezone, support.supported ? await reminderPromptContext(user, { withPartner: false }) : undefined);
  let intentResult: VoiceIntentResult = extraction.intentResult;
  let intentResults: VoiceIntentResult[] = extraction.intentResults ?? [intentResult];
  let unplaced = 0;
  if (support.supported) {
    const resolved = await resolveReminderIntents(user, intentResults, timezone, { selfOnly: true });
    intentResults = resolved.intents;
    intentResult = primaryIntent(resolved) ?? intentResult;
    unplaced = resolved.failures.length;
  }

  const creates = intentResults.filter((r) => r.intent === 'create' && r.event && !r.error);
  if (creates.length > 1) return { kind: 'create', items: creates.map((r) => draftOf(r.event!, timezone)), unplaced, notes: [] };
  if (intentResult.intent === 'create') {
    if (!intentResult.event) return unplaced > 0 ? { kind: 'none', reason: 'unplaced', unplaced } : { kind: 'none', reason: 'nothing' };
    return { kind: 'create', items: [draftOf(intentResult.event, timezone)], unplaced, notes: [] };
  }

  const target = await findIntentTarget(user, intentResult, text, calendars.map((c) => c.calendarId));
  if ('error' in target) return { kind: 'none', reason: NONE_OF[target.error] };
  const id = target.event.eventId;
  const key = id ? (isNativeCalendarId(target.calendarId) ? famcalItemKey(id) : googleKeyOf(target.calendarId, id)) : null;
  if (!key || !parseAnyItemKey(key)) {
    // The matcher found an item the home has no key for: said as not found.
    console.warn(`[fill] user ${user.id}: the ${intentResult.intent}'s event has no home key`);
    return { kind: 'none', reason: 'notFound' };
  }
  if (intentResult.intent === 'delete') return { kind: 'delete', key };
  const updates = convertEditRequestToUpdates(intentResult.editRequest, target.event, timezone, user.reminderTime);
  return { kind: 'edit', key, patch: editPatch(target.event, updates, timezone) };
}

/** New items from photos and PDFs, as the bot's photo handler reads them (it never auto-creates here). */
async function readFiles(user: UserConfig, input: FillInput, calendars: CalendarAssignment[], timezone: string, language: string): Promise<FillAnswer> {
  const media: MediaPart[] = [];
  const notes: FillNote[] = [];
  let unreadablePdfs = 0;
  let encrypted = false;
  for (const file of input.files) {
    if (file.mimeType !== FILL_PDF_TYPE) {
      media.push({ buffer: file.buffer, mimeType: file.mimeType });
      continue;
    }
    try {
      const prepared = await preparePdf(file.buffer);
      if (prepared.encrypted) encrypted = true;
      if (prepared.keptPages < prepared.totalPages && !notes.some((n) => n.kind === 'pdfTrimmed')) notes.push({ kind: 'pdfTrimmed', kept: prepared.keptPages, total: prepared.totalPages });
      media.push({ buffer: prepared.buffer, mimeType: FILL_PDF_TYPE });
    } catch (error) {
      if (!(error instanceof PdfUnreadableError)) throw error;
      console.warn(`[fill] user ${user.id}: a PDF could not be opened`);
      captureError(error, 'calendar-fill', { user_id: user.id }, 'warning');
      unreadablePdfs++;
    }
  }
  if (media.length === 0) return { kind: 'none', reason: 'unreadablePdf' };
  if (unreadablePdfs > 0) notes.push({ kind: 'partsUnreadable' });

  let results: VoiceIntentResult[];
  try {
    const read = await processMediaWithGemini(media, input.text.trim() || undefined, language, calendars, timezone);
    results = dedupeIntents(read.intentResults ?? [read.intentResult]);
  } catch (error) {
    if (!(error instanceof MediaRejectedError)) throw error;
    // The model refused the files: a PDF that went in encrypted most likely needs a password.
    console.warn(`[fill] user ${user.id}: the model could not read the files${encrypted ? ' (an encrypted PDF)' : ''}`);
    return { kind: 'none', reason: encrypted ? 'unreadablePdf' : 'unreadableFiles', notes };
  }
  const creates = results.filter((r) => r.intent === 'create' && r.event && !r.error);
  if (creates.length > 1) return { kind: 'create', items: creates.map((r) => draftOf(r.event!, timezone)), unplaced: 0, notes };
  const first = results[0];
  if (first?.intent === 'create' && first.event) return { kind: 'create', items: [draftOf(first.event, timezone)], unplaced: 0, notes };
  return { kind: 'none', reason: 'nothing', notes };
}

'use client';

// Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md): two sheets over the calendar home, in
// the editor's own look (a full sheet with Cancel and the title, grouped cards, the Save bar).
//
// - FillSheet: the text box (the bot's 2,000 characters; the count shows near the end), "Add a photo or PDF" (photos
//   and PDFs, up to 10, with a row each to remove it) and Read. The container does the read (`onRead`): it closes the
//   sheet when something came of it, or hands back the line to show above Read, and the text and files stay for
//   another try. Cancel closes it while no read is running.
// - FillListSheet: several items found. Each is a row (its title, when, and its calendar); tapping one opens it in the
//   editor (`onOpen`). "Add all" saves the ones the editor's checks pass; one that doesn't (a zman to choose) says to
//   open it. Cancel asks before the list is dropped.

import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FileText, Image as ImageIcon, ImagePlus, X } from 'lucide-react';
import { BottomSheet } from '@/components/app-ui/BottomSheet';
import { ButtonRow, FORM_CSS, FormCard, SaveBar, TextField } from '@/components/app-ui/form-kit';
import { EDITOR_FORM_CSS } from './form-kit';
import { ConfirmSheet } from './ScopeSheet';
import { effectiveAllDay, isByZman, zmanSpecOf, type EditorForm } from '@/src/lib/calendar-view/editor-model';
import type { EditorCalendar } from '@/src/lib/calendar-view/editor-types';
import { FILL_FILES_MAX, FILL_TEXT_MAX } from '@/src/lib/calendar-view/fill-types';
import { fillTypeOf } from '@/src/lib/calendar-view/fill-client';
import { formatDayRange, formatDayShort } from '@/src/lib/calendar-view/format';
import { zmanRuleWords } from '@/src/lib/calendar-view/zman-words';
import type { WeekStart } from '@/src/lib/calendar-view/types';
import { repeatFormText } from './repeat-words';

/** The count shows once the text is this far along. */
const COUNT_FROM = Math.round(FILL_TEXT_MAX * 0.8);

export const FILL_CSS = `
.ch-fill-text .ch-form-notes {
  min-block-size: 168px;
}
.ch-fill-count {
  margin: -4px 4px 0;
  font-size: 13px;
  color: var(--ch-muted);
  text-align: end;
}
.ch-fill-count.is-over {
  color: var(--ch-danger);
}
.ch-fill-add {
  position: relative;
  cursor: pointer;
}
.ch-fill-add:focus-within {
  outline: 2px solid var(--ch-accent);
  outline-offset: -2px;
}
.ch-fill-add .ch-form-label {
  color: var(--ch-accent);
}
.ch-fill-input {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  opacity: 0;
  pointer-events: none;
}
.ch-fill-icon {
  flex: none;
  color: var(--ch-muted);
}
.ch-fill-add .ch-fill-icon {
  color: var(--ch-accent);
}
.ch-fill-name {
  flex: 1 1 auto;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ch-fill-remove {
  flex: none;
  display: inline-grid;
  place-items: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  margin-inline-end: -10px;
  border: 0;
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
  touch-action: manipulation;
}
.ch-fill-remove:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: -2px;
}
.ch-fill-file {
  gap: 10px;
}
`;

/** What came of a read the container did: done (it closes the sheet), or a line for the sheet to show. */
export type FillReply = { kind: 'done' } | { kind: 'message'; text: string };

/** The sheet's header: Cancel and the title, as the editor's. */
function Head({ title, cancel, onCancel }: { title: string; cancel: string; onCancel: () => void }) {
  return (
    <header className="ch-editor-head">
      <button type="button" className="ch-editor-cancel" onClick={onCancel}>
        {cancel}
      </button>
      <h1 className="ch-editor-title">{title}</h1>
      <span aria-hidden="true" />
    </header>
  );
}

/** The container's BackButton cancels a sheet through its ref, as the editor's. */
function useCancelRef(cancelRef: MutableRefObject<(() => void) | null> | undefined, cancel: () => void) {
  const latest = useRef(cancel);
  useEffect(() => {
    latest.current = cancel;
  });
  useEffect(() => {
    if (!cancelRef) return;
    const ref = cancelRef;
    ref.current = () => latest.current();
    return () => {
      ref.current = null;
    };
  }, [cancelRef]);
}

export interface FillSheetProps {
  onRead: (text: string, files: File[]) => Promise<FillReply>;
  onClose: () => void;
  cancelRef?: MutableRefObject<(() => void) | null>;
}

export function FillSheet({ onRead, onClose, cancelRef }: FillSheetProps) {
  const t = useTranslations('calendarHome');
  const hintId = useId();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const over = text.length > FILL_TEXT_MAX;

  const close = () => {
    if (!busy) onClose();
  };
  useCancelRef(cancelRef, close);
  const pick = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    if (input.current) input.current.value = '';
    if (picked.length === 0) return;
    const usable = picked.filter((f) => fillTypeOf(f) !== null);
    const next = [...files, ...usable];
    if (next.length > FILL_FILES_MAX) setMessage(t('fill.errors.tooMany', { max: FILL_FILES_MAX }));
    else if (usable.length < picked.length) setMessage(t('fill.errors.notFile'));
    else setMessage(null);
    setFiles(next.slice(0, FILL_FILES_MAX));
  };
  const read = async () => {
    if (busy) return;
    if (over) return setMessage(t('fill.errors.tooLong', { max: FILL_TEXT_MAX }));
    if (text.trim() === '' && files.length === 0) return setMessage(t('fill.errors.empty'));
    setBusy(true);
    setMessage(null);
    try {
      const reply = await onRead(text, files);
      if (reply.kind === 'message') setMessage(reply.text);
    } catch {
      // Never stuck busy: Cancel and Back wait on it.
      setMessage(t('fill.errors.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet label={t('fill.title')} closeLabel={t('editor.cancel')} onClose={close} variant="full" card closeDisabled={busy}>
      <style>{FORM_CSS}</style>
      <style>{EDITOR_FORM_CSS}</style>
      <style>{FILL_CSS}</style>
      <Head title={t('fill.title')} cancel={t('editor.cancel')} onCancel={close} />
      <div className="ch-editor-body">
        <div className="ch-form-page">
          <FormCard>
            <div className="ch-fill-text">
              <TextField
                label={t('fill.textLabel')}
                placeholder={t('fill.placeholder')}
                value={text}
                multiline
                rows={8}
                disabled={busy}
                onChange={(value) => {
                  setText(value);
                  if (message) setMessage(null);
                }}
              />
            </div>
          </FormCard>
          {text.length >= COUNT_FROM ? (
            <p className={over ? 'ch-fill-count is-over' : 'ch-fill-count'} aria-live="polite">
              <bdi dir="ltr">{t('fill.count', { count: text.length, max: FILL_TEXT_MAX })}</bdi>
            </p>
          ) : null}

          <FormCard>
            {files.map((file, i) => (
              <div className="ch-form-row ch-fill-file" key={`${i}-${file.name}-${file.size}`}>
                {fillTypeOf(file) === 'application/pdf' ? <FileText className="ch-fill-icon" size={20} aria-hidden="true" /> : <ImageIcon className="ch-fill-icon" size={20} aria-hidden="true" />}
                <span className="ch-fill-name" dir="auto">
                  {file.name}
                </span>
                <button
                  type="button"
                  className="ch-fill-remove"
                  aria-label={t('fill.removeFile', { name: file.name })}
                  disabled={busy}
                  onClick={() => {
                    setFiles(files.filter((_, j) => j !== i));
                    setMessage(null);
                  }}
                >
                  <X size={20} aria-hidden="true" />
                </button>
              </div>
            ))}
            {files.length < FILL_FILES_MAX ? (
              <label className="ch-form-row ch-fill-add">
                <span className="ch-form-label">
                  <span>{t('fill.addFiles')}</span>
                </span>
                <ImagePlus className="ch-fill-icon" size={20} aria-hidden="true" />
                <input
                  ref={input}
                  className="ch-fill-input"
                  type="file"
                  accept="image/*,application/pdf"
                  multiple
                  disabled={busy}
                  aria-describedby={hintId}
                  onChange={(e) => pick(e.target.files)}
                />
              </label>
            ) : null}
          </FormCard>
          <p id={hintId} className="ch-form-fixed">
            {t('fill.filesHint')}
          </p>
        </div>
      </div>
      <SaveBar label={t('fill.read')} busy={busy} status={busy ? t('fill.reading') : null} error={message} onSave={() => void read()} />
    </BottomSheet>
  );
}

/** One found item in the list: its form, and whether "Add all" can save it as it is. */
export interface FillListItem {
  id: number;
  form: EditorForm;
  ready: boolean;
  /** "Add all" tried it and it was refused. */
  failed?: boolean;
}

export interface FillListSheetProps {
  items: FillListItem[];
  /** Lines about the read: a long PDF, files left out, reminders that couldn't be set up. */
  notes: string[];
  calendars: readonly EditorCalendar[];
  weekStart: WeekStart;
  busy: boolean;
  error: string | null;
  onOpen: (id: number) => void;
  onAddAll: () => void;
  onClose: () => void;
  cancelRef?: MutableRefObject<(() => void) | null>;
}

export function FillListSheet({ items, notes, calendars, weekStart, busy, error, onOpen, onAddAll, onClose, cancelRef }: FillListSheetProps) {
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  const [asking, setAsking] = useState(false);
  const ready = items.filter((i) => i.ready && !i.failed).length;
  // Back on the question closes it; else it asks before the list is dropped.
  const cancel = () => {
    if (asking) setAsking(false);
    else if (!busy) setAsking(true);
  };
  useCancelRef(cancelRef, cancel);

  /** When, as the agenda would say it: the days, the times on the clock, a reminder's zman; and its repeat. */
  const whenOf = useMemo(
    () => (form: EditorForm) => {
      const days = formatDayRange(form.startDay, form.kind === 'event' ? form.endDay : form.startDay, locale);
      const zman = isByZman(form) && form.zmanPick !== '' ? zmanRuleWords(t, zmanSpecOf(form), null) : null;
      // Times read left to right inside a Hebrew line: each is isolated (LRI … PDI).
      const ltr = (s: string) => `\u2066${s}\u2069`;
      const time = effectiveAllDay(form) ? (zman ?? (form.kind === 'event' ? t('editor.allDay') : null)) : ltr(form.kind === 'event' ? `${form.startTime}–${form.endTime}` : form.startTime);
      const spansDays = !effectiveAllDay(form) && form.kind === 'event' && form.endDay !== form.startDay;
      const when = spansDays ? `${formatDayShort(form.startDay, locale)} ${ltr(form.startTime)} – ${formatDayShort(form.endDay, locale)} ${ltr(form.endTime)}` : [days, time].filter(Boolean).join(', ');
      const repeat = form.repeat === 'none' ? null : repeatFormText(t, locale, form.repeat, { startDay: form.startDay, weekStart, anchorDay: form.startDay });
      return [when, repeat].filter(Boolean).join(', ');
    },
    [t, locale, weekStart]
  );
  const calendarOf = (form: EditorForm) => (form.kind === 'reminder' ? t('editor.kind.reminder') : (calendars.find((c) => c.id === form.calendarId)?.name ?? ''));

  return (
    <>
      <BottomSheet label={t('fill.list.title', { count: items.length })} closeLabel={t('editor.cancel')} onClose={cancel} variant="full" card closeDisabled={busy}>
        <style>{FORM_CSS}</style>
        <style>{EDITOR_FORM_CSS}</style>
        <Head title={t('fill.list.title', { count: items.length })} cancel={t('editor.cancel')} onCancel={cancel} />
        <div className="ch-editor-body">
          <div className="ch-form-page">
            <p className="ch-form-fixed">{t('fill.list.hint')}</p>
            <FormCard>
              {items.map((item) => (
                <ButtonRow
                  key={item.id}
                  label={item.form.title}
                  hint={whenOf(item.form)}
                  value={calendarOf(item.form)}
                  disabled={busy}
                  error={item.failed || !item.ready ? t('fill.list.needsOpen') : null}
                  onClick={() => onOpen(item.id)}
                />
              ))}
            </FormCard>
            {notes.map((note) => (
              <p className="ch-form-fixed" key={note}>
                {note}
              </p>
            ))}
          </div>
        </div>
        {ready > 0 ? (
          <SaveBar label={t('fill.list.addAll', { count: ready })} busy={busy} error={error} onSave={onAddAll} />
        ) : error ? (
          // Nothing left to add at once (each needs opening): the line stays, with no button.
          <div className="ch-save-bar">
            <p className="ch-form-error" role="alert">
              {error}
            </p>
          </div>
        ) : null}
      </BottomSheet>
      {asking ? (
        <ConfirmSheet
          heading={t('fill.list.discard')}
          confirmLabel={t('editor.discard.confirm')}
          cancelLabel={t('editor.discard.keep')}
          danger
          busy={false}
          error={null}
          onConfirm={() => {
            setAsking(false);
            onClose();
          }}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}

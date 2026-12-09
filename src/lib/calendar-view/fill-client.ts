// Fill from text's requests (docs/superpowers/specs/2026-12-09-fill-from-text-design.md): the read (POST
// /api/calendar/fill, multipart, photos shrunk here first) and "Add all" (POST /api/calendar/items/batch). Client
// components only; nothing here touches window at import, and nothing throws: a failure reads as `failed`. Neither has a
// time limit of ours: a read is a model call that can take half a minute, and "Add all" is several writes.

import { initDataHeaders } from '../read-init-data';
import { send } from './editor-client';
import type { CreateItemBody } from './editor-types';
import {
  FILL_BYTES_MAX,
  FILL_FILES_MAX,
  FILL_IMAGE_TYPES,
  FILL_PDF_TYPE,
  type BatchItemResult,
  type FillAnswer,
  type FillDraft,
} from './fill-types';

export type FillOutcome =
  | { kind: 'answer'; answer: FillAnswer }
  | { kind: 'notAllowed' }
  | { kind: 'tooLarge' }
  | { kind: 'busy' }
  | { kind: 'failed' };

export type AddAllOutcome = { kind: 'ok'; results: BatchItemResult[] } | { kind: 'failed' };

/** The home's dependency for Fill from text, so a smoke can fake it. */
export interface FillApi {
  read: (userId: number, text: string, files: readonly File[]) => Promise<FillOutcome>;
  addAll: (userId: number, items: Array<Omit<CreateItemBody, 'user_id' | 'initData'>>) => Promise<AddAllOutcome>;
}

/** A photo's longest side after shrinking, and its JPEG quality: text on a flyer stays sharp at this size. */
const PHOTO_SIDE_MAX = 2048;
const PHOTO_QUALITY = 0.85;
/** A JPEG this small and no larger than PHOTO_SIDE_MAX is sent as it is. */
const PHOTO_KEEP_BYTES = 1.5 * 1024 * 1024;

const EXTENSION_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', pdf: FILL_PDF_TYPE };

/** The type the reader takes for a picked file (some pickers give none: then its extension), or null. */
export function fillTypeOf(file: Pick<File, 'type' | 'name'>): string | null {
  const given = file.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : file.type.toLowerCase();
  const type = given || EXTENSION_TYPES[file.name.split('.').pop()?.toLowerCase() ?? ''] || '';
  return type === FILL_PDF_TYPE || (FILL_IMAGE_TYPES as readonly string[]).includes(type) ? type : null;
}

/**
 * A photo made at most PHOTO_SIDE_MAX on its longest side, as a JPEG: a phone photo of several MB becomes a few hundred
 * KB. One the browser can't decode (HEIC outside Safari) or that would not get smaller goes as it is; so does a PDF.
 */
export async function shrinkPhoto(file: File, type: string): Promise<Blob> {
  if (type === FILL_PDF_TYPE || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, PHOTO_SIDE_MAX / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && type === 'image/jpeg' && file.size <= PHOTO_KEEP_BYTES) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    // A JPEG has no transparency: a transparent flyer's background is white, as it is seen, not black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', PHOTO_QUALITY));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const WALL = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

function isDraft(value: unknown): value is FillDraft {
  return (
    isObject(value) &&
    (value.kind === 'event' || value.kind === 'reminder') &&
    typeof value.title === 'string' &&
    typeof value.location === 'string' &&
    typeof value.notes === 'string' &&
    typeof value.allDay === 'boolean' &&
    typeof value.start === 'string' &&
    WALL.test(value.start) &&
    typeof value.end === 'string' &&
    WALL.test(value.end) &&
    (value.repeat === null || isObject(value.repeat)) &&
    (value.calendarId === null || typeof value.calendarId === 'string')
  );
}

/** The answer's shape, as far as the sheet reads it. */
export function isFillAnswer(value: unknown): value is FillAnswer {
  if (!isObject(value)) return false;
  switch (value.kind) {
    case 'create':
      return Array.isArray(value.items) && value.items.length > 0 && value.items.every(isDraft) && typeof value.unplaced === 'number' && Array.isArray(value.notes);
    case 'edit':
      return typeof value.key === 'string' && isObject(value.patch);
    case 'delete':
      return typeof value.key === 'string';
    case 'none':
      return typeof value.reason === 'string';
    default:
      return false;
  }
}

async function read(userId: number, text: string, files: readonly File[]): Promise<FillOutcome> {
  if (files.length > FILL_FILES_MAX) return { kind: 'tooLarge' };
  const form = new FormData();
  form.append('text', text);
  let total = 0;
  for (const file of files) {
    const type = fillTypeOf(file);
    if (!type) return { kind: 'failed' };
    const blob = await shrinkPhoto(file, type);
    total += blob.size;
    if (total > FILL_BYTES_MAX) return { kind: 'tooLarge' };
    // The shrunk photo is a JPEG; anything else keeps its type.
    const sentType = blob === file ? type : 'image/jpeg';
    form.append('files', new File([blob], sentType === FILL_PDF_TYPE ? 'file.pdf' : 'photo', { type: sentType }));
  }
  try {
    const res = await fetch(`/api/calendar/fill?${new URLSearchParams({ user_id: String(userId) })}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: initDataHeaders(),
      body: form,
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.status === 200 && isObject(body) && body.status === 'ok' && isFillAnswer(body)) return { kind: 'answer', answer: body };
    if (res.status === 403) return { kind: 'notAllowed' };
    if (res.status === 413) return { kind: 'tooLarge' };
    if (res.status === 429) return { kind: 'busy' };
    return { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

async function addAll(userId: number, items: Array<Omit<CreateItemBody, 'user_id' | 'initData'>>): Promise<AddAllOutcome> {
  const res = await send('/api/calendar/items/batch', { method: 'POST', body: { user_id: userId, items } });
  if (!res || res.status !== 200 || !isObject(res.body) || !Array.isArray(res.body.results) || res.body.results.length !== items.length) return { kind: 'failed' };
  return { kind: 'ok', results: res.body.results as BatchItemResult[] };
}

export const REAL_FILL: FillApi = { read, addAll };

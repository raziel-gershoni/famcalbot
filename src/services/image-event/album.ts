/**
 * Telegram albums (media groups) for the invitation reader.
 *
 * Telegram delivers an album as separate webhook updates that share a media_group_id and
 * sends no "last part" marker. It sends one chat's updates ONE AT A TIME: the next update
 * is held back until the webhook answered the previous one. So a webhook must never wait
 * for the rest of the album: it stores its part in Redis and answers at once. A Redis lock
 * (SET NX) elects ONE part as the leader; the leader's quiet wait and Gemini read run in
 * the background (the process is persistent), until no new part has arrived for a quiet
 * period, then every part is read in one Gemini request (handleMediaMessage).
 *
 * Redis keys, all under album:{chatId}:{media_group_id}:
 *   seen  set of file_unique_id: a part counts once, even if Telegram retries the update
 *         (also after the album was already read)
 *   parts list of JSON parts, drained by the leader
 *   lock  the leader's lock
 */

import { redis } from '../../utils/redis';
import { keepLockAlive } from '../../utils/redis-lock';
import { getMessagingService } from '../telegram';
import { startTypingInterval } from '../telegram/command-pipeline';
import { captureError } from '../../lib/error-capture';
import {
  handleMediaMessage,
  replyAlbumFailed,
  replyUnsupportedDocument,
  mediaFileOfDocument,
  type MediaFile,
  type TelegramDocument,
  type TelegramPhotoSize,
  type TelegramUser,
} from './handler';

/** Telegram puts at most 10 items in an album (longer sets arrive as several albums). */
export const MAX_ALBUM_PARTS = 10;

export const albumConfig = {
  /** How long the leader waits with no new part before reading the album. */
  quietMs: 1500,
};

/** The leader's lock: kept alive through the read (keepLockAlive; a Gemini read has no time limit of our own), so a second leader cannot start mid-read; it lasts this long after the last renewal. */
const LOCK_TTL_SECONDS = 300;
/** Collected parts and the seen set expire on their own if nothing drains them. */
const KEY_TTL_SECONDS = 600;

type PartKind = 'image' | 'pdf' | 'video' | 'other';

interface AlbumPart {
  messageId: number;
  kind: PartKind;
  fileId: string;
  mimeType: string;
  fileSize?: number;
  caption?: string;
}

/** The slice of a Telegram message an album part needs. */
export interface AlbumMessage {
  message_id: number;
  chat: { id: number };
  from?: TelegramUser;
  caption?: string;
  media_group_id?: string;
  photo?: TelegramPhotoSize[];
  video?: { file_id: string; file_unique_id: string; mime_type?: string; file_size?: number };
  document?: TelegramDocument;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Redis may hand a stored JSON string back already parsed. */
function parsePart(raw: unknown): AlbumPart {
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as AlbumPart;
}

/** What a message contributes to its album, with the id that makes it count once. */
function partOfMessage(message: AlbumMessage): { part: AlbumPart; uniqueId: string } | null {
  const base = { messageId: message.message_id, caption: message.caption };
  if (message.photo && message.photo.length > 0) {
    // Telegram sends ascending resolutions; the last is the highest.
    const photo = message.photo[message.photo.length - 1];
    return {
      uniqueId: photo.file_unique_id,
      part: { ...base, kind: 'image', fileId: photo.file_id, mimeType: 'image/jpeg', fileSize: photo.file_size },
    };
  }
  if (message.video) {
    return {
      uniqueId: message.video.file_unique_id,
      part: { ...base, kind: 'video', fileId: message.video.file_id, mimeType: message.video.mime_type || 'video/mp4', fileSize: message.video.file_size },
    };
  }
  if (message.document) {
    const file = mediaFileOfDocument(message.document);
    return {
      uniqueId: message.document.file_unique_id,
      part: {
        ...base,
        kind: file ? file.kind : 'other',
        fileId: message.document.file_id,
        mimeType: file ? file.mimeType : message.document.mime_type || 'application/octet-stream',
        fileSize: message.document.file_size,
      },
    };
  }
  return null;
}

/** Is this message one part of an album? Such a message is never handled as a single photo. */
export function isAlbumPart(message: Partial<AlbumMessage> | undefined): message is AlbumMessage {
  return !!message?.media_group_id && !!(message.photo?.length || message.video || message.document);
}

/**
 * Store one part of an album and return. The part that wins the lock becomes the leader:
 * its quiet wait and the read of the whole album run in the background, never inside this
 * call, because Telegram holds the album's next part until this webhook has answered.
 */
export async function handleAlbumPart(message: AlbumMessage): Promise<void> {
  const from = message.from;
  const groupId = message.media_group_id;
  const found = partOfMessage(message);
  if (!from || !groupId || !found) return;

  const chatId = message.chat.id;
  const key = `album:${chatId}:${groupId}`;
  const seenKey = `${key}:seen`;
  const partsKey = `${key}:parts`;
  const lockKey = `${key}:lock`;
  // The log names the album by Telegram's group id: the key holds the chat's id
  const label = `${groupId} message ${message.message_id}`;

  try {
    if (await redis.sismember(seenKey, found.uniqueId)) {
      // Delivered again. A process killed right after it stored the part led no read: then this delivery does
      if ((await redis.llen(partsKey)) === 0) {
        console.log(`[Album] ${label}: part ${found.uniqueId} already seen, ignoring (Telegram retry)`);
        return;
      }
      console.log(`[Album] ${label}: part ${found.uniqueId} already stored, the album waits for its read`);
    } else {
      // Marked as seen only once it is stored: killed in between, the next delivery stores it twice and it is read once
      await redis.rpush(partsKey, JSON.stringify(found.part));
      await redis.expire(partsKey, KEY_TTL_SECONDS);
      await redis.sadd(seenKey, found.uniqueId);
      await redis.expire(seenKey, KEY_TTL_SECONDS);
      console.log(`[Album] ${label}: stored ${found.part.kind} part ${found.uniqueId}`);
    }
  } catch (error) {
    // The part is not handled as a single photo; the album is read without it.
    console.error(`[Album] ${label}: could not store the part:`, error);
    captureError(error, 'album-collect', { album: groupId });
    return;
  }

  try {
    const acquired = await redis.set(lockKey, Date.now(), { nx: true, ex: LOCK_TTL_SECONDS });
    if (acquired !== 'OK') {
      console.log(`[Album] ${label}: another request is reading this album, leaving the part to it`);
      return;
    }
  } catch (error) {
    console.error(`[Album] ${label}: could not take the album lock:`, error);
    captureError(error, 'album-collect', { album: groupId });
    return;
  }

  console.log(`[Album] ${label}: leading the read in the background`);
  // Fire-and-forget: leadAlbum handles its own errors; the catch is for a failure in that
  // handling itself, so nothing ever surfaces as an unhandled rejection.
  leadAlbum(chatId, from, { groupId, partsKey, lockKey }).catch(error => {
    console.error(`[Album] ${groupId}: background read failed unexpectedly:`, error);
    captureError(error, 'album-read', { album: groupId });
  });
}

/** Wait until the album has been quiet for quietMs (or is full), then return. */
async function waitForQuiet(partsKey: string, label: string): Promise<void> {
  let count = await redis.llen(partsKey);
  for (;;) {
    if (count >= MAX_ALBUM_PARTS) {
      console.log(`[Album] ${label}: ${count} parts, the album is full`);
      return;
    }
    await sleep(albumConfig.quietMs);
    const now = await redis.llen(partsKey);
    if (now === count) {
      console.log(`[Album] ${label}: quiet for ${albumConfig.quietMs} ms with ${count} part(s)`);
      return;
    }
    console.log(`[Album] ${label}: ${now - count} more part(s) arrived, waiting again`);
    count = now;
  }
}

async function leadAlbum(
  chatId: number,
  from: TelegramUser,
  keys: { groupId: string; partsKey: string; lockKey: string }
): Promise<void> {
  const { groupId, partsKey, lockKey } = keys;
  let holdingLock = true;
  /** This round's read has been answered to the user (the card, "no events" or the unsupported note): a later failure must not add an error reply. */
  let answered = false;
  let stopTyping: () => void = () => {};

  try {
    while (holdingLock) {
      // Typing runs through the quiet wait, the downloads and the read, in every round.
      stopTyping = startTypingInterval(chatId, getMessagingService());
      await waitForQuiet(partsKey, groupId);

      answered = false;
      // Take everything collected so far; parts landing from now on stay in the list.
      const raw = await redis.lrange(partsKey, 0, -1);
      await redis.ltrim(partsKey, raw.length, -1);
      const parts = [...new Map(raw.map(parsePart).map(p => [p.messageId, p])).values()].sort((a, b) => a.messageId - b.messageId);
      console.log(`[Album] ${groupId}: reading ${parts.length} part(s): ${parts.map(p => p.kind).join(',')}`);

      const files: MediaFile[] = parts
        .filter(p => p.kind === 'image' || p.kind === 'pdf')
        .map(p => ({ fileId: p.fileId, mimeType: p.mimeType, kind: p.kind as 'image' | 'pdf', fileSize: p.fileSize }));
      const skippedVideos = parts.filter(p => p.kind === 'video').length;
      const unsupportedParts = parts.filter(p => p.kind === 'other').length;
      // The caption of any item is the album's caption.
      const caption = [...new Set(parts.map(p => p.caption?.trim()).filter((c): c is string => !!c))].join('\n');

      if (files.length === 0 && unsupportedParts > 0) {
        // Like a lone unsupported document, but ONE reply for the whole album.
        console.log(`[Album] ${groupId}: nothing to read (${skippedVideos} video, ${unsupportedParts} unsupported); replying once`);
        await replyUnsupportedDocument(chatId, from.id);
      } else if (files.length === 0) {
        console.log(`[Album] ${groupId}: nothing to read (${skippedVideos} video); ignoring like a lone video`);
      } else {
        const stopRenewing = keepLockAlive(lockKey, LOCK_TTL_SECONDS);
        try {
          await handleMediaMessage(chatId, from.id, from, files, caption || undefined, { skippedVideos, unsupportedParts, stopTyping });
        } finally {
          stopRenewing();
        }
      }

      answered = true;
      stopTyping();

      // Release, then look again: a part that landed while we read must not be stranded.
      await redis.del(lockKey);
      holdingLock = false;
      const left = await redis.llen(partsKey);
      if (left === 0) break;
      console.log(`[Album] ${groupId}: ${left} part(s) arrived during the read, taking the lock again`);
      holdingLock = (await redis.set(lockKey, Date.now(), { nx: true, ex: LOCK_TTL_SECONDS })) === 'OK';
    }
  } catch (error) {
    console.error(`[Album] ${groupId}: error while reading the album:`, error);
    captureError(error, 'album-read', { album: groupId });
    stopTyping();
    if (answered) {
      // The user already has their answer: no error reply, and the parts that landed during the read stay for the next part's leader.
      if (holdingLock) {
        try {
          await redis.del(lockKey);
        } catch (delError) {
          console.error(`[Album] ${groupId}: could not free the lock (it expires on its own):`, delError);
          captureError(delError, 'album-read', { album: groupId }, 'warning');
        }
      }
      return;
    }
    if (holdingLock) {
      // Drop what was collected (the user is told below and can resend), then free the lock.
      try {
        await redis.del(partsKey);
        await redis.del(lockKey);
      } catch (delError) {
        console.error(`[Album] ${groupId}: could not clear the album (it expires on its own):`, delError);
        captureError(delError, 'album-read', { album: groupId }, 'warning');
      }
    }
    await replyAlbumFailed(chatId, from.id);
  } finally {
    stopTyping();
  }
}

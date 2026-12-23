import { NextRequest, NextResponse, after } from 'next/server';
import { getUserById, updateUserById } from '@/src/services/user-service';
import { settingsRateLimiter } from '@/src/lib/rate-limit';
import { verifyUserAuth } from '@/src/lib/api-auth';
import { captureError } from '@/src/lib/error-capture';
import { setUserMenuButton } from '@/src/services/telegram';
import { syncReminderCacheEntry } from '@/src/services/reminder-cache';
import { savePlaceNow } from '@/src/services/zmanim/place';
import { trackActivityAsync } from '@/src/services/analytics-service';
import { changedSettingFields } from '@/src/lib/settings-changes';
import { canReceiveReminderPings } from '@/src/services/native-reminders/support';
import { invalidateDueGate } from '@/src/services/native-reminders/due-gate';
import { isValidReminderTime, reminderTimeOf } from '@/src/lib/reminder-time';
import { isCommunity } from '@/src/services/zmanim/sets';
import { isVoiceFormat } from '@/src/services/voice-show/types';
import { channelsOf, platformAvailable } from '@/src/lib/delivery-platform';
import { isGender } from '@/src/lib/gender';
import { isMonthMode } from '@/src/lib/calendar-view/month-mode';


export async function POST(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('user_id');
    const body = await request.json();
    const { language, gender, location, messagingPlatform, culture, globalRules, name, textSummaryEnabled, voiceSummaryEnabled, weatherEnabled, includeLookaheadInTomorrow, lookaheadAlways7Days, preferredMorningHour, preferredEveningHour, dailySummaryDays, tomorrowSummaryDays, remindersEnabled, defaultReminderMinutes, reminderTime, pickupRemindersEnabled, voiceInputEnabled, pauseOnShabbat, zmanimCommunity, dafYomi, monthMode, initData } = body;
    // "Voice style" (Settings, under the voice switch): the two-host show or the calm single voice
    const { voiceFormat } = body;

    // Authentication and rate limiting
    const auth = await verifyUserAuth(request, userId, initData, settingsRateLimiter, 'settings');
    if (!auth.success) {
      return auth.response;
    }

    // Input validation
    if (globalRules !== undefined) {
      if (!Array.isArray(globalRules) || globalRules.length > 3) {
        return NextResponse.json({ error: 'Invalid globalRules' }, { status: 400 });
      }
      for (const rule of globalRules) {
        if (typeof rule !== 'string' || rule.length > 200) {
          return NextResponse.json({ error: 'Rule too long (max 200 chars)' }, { status: 400 });
        }
      }
    }
    if (name !== undefined && (typeof name !== 'string' || name.length > 50)) {
      return NextResponse.json({ error: 'Invalid name' }, { status: 400 });
    }
    // "Address me as": a closed set of two. Anything else (null, '', 'other', a number) is refused, never stored.
    if (gender !== undefined && !isGender(gender)) {
      return NextResponse.json({ error: 'Invalid gender' }, { status: 400 });
    }
    // A closed set: show or calm (src/services/voice-show/types.ts). Anything else is refused, never stored.
    if (voiceFormat !== undefined && !isVoiceFormat(voiceFormat)) {
      return NextResponse.json({ error: 'Invalid voiceFormat' }, { status: 400 });
    }
    if (reminderTime !== undefined && !isValidReminderTime(reminderTime)) {
      return NextResponse.json({ error: 'Invalid reminderTime' }, { status: 400 });
    }
    // A closed set: sephardi, ashkenazi or chabad (src/services/zmanim/sets.ts).
    if (zmanimCommunity !== undefined && !isCommunity(zmanimCommunity)) {
      return NextResponse.json({ error: 'Invalid zmanimCommunity' }, { status: 400 });
    }
    // A closed set: gregorian or hebrew (src/lib/calendar-view/month-mode.ts). Anything else is refused, never stored.
    if (monthMode !== undefined && !isMonthMode(monthMode)) {
      return NextResponse.json({ error: 'Invalid monthMode' }, { status: 400 });
    }
    // Where the summaries go can only be a channel the person has: a platform that names one they lack would leave
    // nothing to deliver to. Refused and never stored (the page offers the choice only to a person with both).
    const channels = channelsOf(auth.user);
    if (messagingPlatform && (channels.telegram || channels.whatsapp) && !platformAvailable(messagingPlatform, auth.user)) {
      console.warn(`[settings] user ${auth.user.id} asked for platform ${JSON.stringify(messagingPlatform).slice(0, 40)} but has telegram=${channels.telegram} whatsapp=${channels.whatsapp}; refused`);
      return NextResponse.json({ error: 'platform_unavailable' }, { status: 400 });
    }
    // The reminder time is for whoever FamCal reminders can ping (their own plan, or a partner's
    // reminders for them). When it isn't allowed, only that field is dropped: it must never
    // cost the rest of the save (a trial that ended while Settings was open, a switched-off plan).
    let acceptedReminderTime: string | undefined;
    if (isValidReminderTime(reminderTime)) {
      if (await canReceiveReminderPings(auth.user)) {
        acceptedReminderTime = reminderTime;
      } else {
        console.warn(`[settings] reminderTime ignored for user ${auth.user.id}: FamCal reminders can't ping them (no Telegram, switch off, or no plan for them or their partner); the rest of the save goes through`);
        captureError(new Error('reminderTime ignored: reminders not available'), 'settings-reminder-time', { api_route: '/api/settings', user_id: auth.user.id }, 'warning');
      }
    }
    const isValidDaysArray = (arr: unknown): arr is number[] =>
      Array.isArray(arr) && arr.length >= 1 && arr.length <= 7 &&
      arr.every((d: unknown) => typeof d === 'number' && d >= 0 && d <= 6);
    if (dailySummaryDays !== undefined && !isValidDaysArray(dailySummaryDays)) {
      return NextResponse.json({ error: 'Invalid dailySummaryDays' }, { status: 400 });
    }
    if (tomorrowSummaryDays !== undefined && !isValidDaysArray(tomorrowSummaryDays)) {
      return NextResponse.json({ error: 'Invalid tomorrowSummaryDays' }, { status: 400 });
    }

    // A changed location moves the cached timezone, and the coordinates and highest ground (zmanim),
    // with it: the zone would stay up to 24 h, and the coordinates for good. Compared trimmed, so spaces
    // alone are no change; an empty location is not saved (`location || undefined` below), so it
    // changes nothing here either.
    const newLocation = typeof location === 'string' ? location.trim() : '';
    const locationChanged = newLocation !== '' && newLocation !== (auth.user.location ?? '').trim();

    // auth.user is the row the credential proved (a Telegram user, or a WhatsApp session's DB id)
    const update = {
      language: language || undefined,  // Locale code: 'he', 'en', 'ru'
      // Who the voice show and the summaries say the person is (read fresh from the row at each use: nothing caches it)
      gender: isGender(gender) ? gender : undefined,
      location: location || undefined,
      messagingPlatform: messagingPlatform || undefined,
      culture: culture || undefined,
      globalRules: Array.isArray(globalRules) ? globalRules : undefined,
      textSummaryEnabled: typeof textSummaryEnabled === 'boolean' ? textSummaryEnabled : undefined,
      voiceSummaryEnabled: typeof voiceSummaryEnabled === 'boolean' ? voiceSummaryEnabled : undefined,
      // The voice notes read the row at send time (voiceFormatOf): nothing caches it
      voiceFormat: isVoiceFormat(voiceFormat) ? voiceFormat : undefined,
      weatherEnabled: typeof weatherEnabled === 'boolean' ? weatherEnabled : undefined,
      includeLookaheadInTomorrow: typeof includeLookaheadInTomorrow === 'boolean' ? includeLookaheadInTomorrow : undefined,
      lookaheadAlways7Days: typeof lookaheadAlways7Days === 'boolean' ? lookaheadAlways7Days : undefined,
      preferredMorningHour: typeof preferredMorningHour === 'number' ? preferredMorningHour : undefined,
      preferredEveningHour: typeof preferredEveningHour === 'number' ? preferredEveningHour : undefined,
      dailySummaryDays: isValidDaysArray(dailySummaryDays) ? dailySummaryDays : undefined,
      tomorrowSummaryDays: isValidDaysArray(tomorrowSummaryDays) ? tomorrowSummaryDays : undefined,
      remindersEnabled: typeof remindersEnabled === 'boolean' ? remindersEnabled : undefined,
      defaultReminderMinutes: typeof defaultReminderMinutes === 'number' ? defaultReminderMinutes : undefined,
      reminderTime: acceptedReminderTime,
      pickupRemindersEnabled: typeof pickupRemindersEnabled === 'boolean' ? pickupRemindersEnabled : undefined,
      voiceInputEnabled: typeof voiceInputEnabled === 'boolean' ? voiceInputEnabled : undefined,
      // The Shabbat and Yom Tov pause (src/services/zmanim/pause.ts); the reminder cache below carries it to the 5-minute run
      pauseOnShabbat: typeof pauseOnShabbat === 'boolean' ? pauseOnShabbat : undefined,
      // The home reads it at page load; nothing caches it.
      dafYomi: typeof dafYomi === 'boolean' ? dafYomi : undefined,
      // Read at page load like dafYomi; nothing caches it.
      monthMode: isMonthMode(monthMode) ? monthMode : undefined,
      // Whose zmanim: a reminder by zman and the pause windows are counted by this community's set
      zmanimCommunity: isCommunity(zmanimCommunity) ? zmanimCommunity : undefined
    };
    // The old place's coordinates must never sit beside the new name, so a changed location clears them
    // in the same write; the lookup below fills them again (and the lazy fill does, if it fails).
    // Not part of `update`: they are no setting the person changed.
    const clearedPlace = locationChanged ? { latitude: null, longitude: null, elevationM: null } : {};
    const updatedUser = await updateUserById(auth.user.id, { ...update, ...clearedPlace });

    // The names of the fields this save changed, never their values; a save that changed nothing logs nothing.
    const changedFields = changedSettingFields(auth.user as unknown as Record<string, unknown>, update);
    if (changedFields.length > 0) trackActivityAsync(auth.user.id, 'settings_changed', { changed_fields: changedFields });

    // A new reminder time moves the date-only pings the due gate has memoed: wake the pass.
    if (acceptedReminderTime !== undefined && acceptedReminderTime !== reminderTimeOf(auth.user)) invalidateDueGate();
    // Another community's set moves every reminder by zman to other times: the same wake.
    if (isCommunity(zmanimCommunity) && zmanimCommunity !== auth.user.zmanimCommunity) invalidateDueGate();

    // The lookup runs after the response, so the save answers at once. savePlaceNow runs saveUserPlace, the one writer
    // of the coordinates and the height, as a fill of its own (a read meanwhile joins it; its outcome is remembered),
    // and it moves the cached zone with them. The reminder cache holds
    // the place the Shabbat and Yom Tov pause counts from (the 5-minute alert run reads no database), so the
    // lookup's place goes into the cache entry now, not at the next hourly sync.
    if (locationChanged) {
      const id = auth.user.id;
      after(async () => {
        try {
          const saved = await savePlaceNow(id, newLocation);
          // The row as it is now (a later save may have changed other settings since this one)
          const fresh = saved ? await getUserById(id) : null;
          if (fresh) await syncReminderCacheEntry(fresh);
        } catch (error) {
          captureError(error, 'settings-timezone', { api_route: '/api/settings', user_id: id }, 'warning');
        }
      });
    }

    // Update reminder cache (no extra DB query - uses data from updateUserById): who belongs in it
    // is the hourly sync's rule (syncReminderCacheEntry).
    await syncReminderCacheEntry(updatedUser);

    // Update menu button when language changes (Telegram users only; the chat is the telegramId)
    if (language && auth.user.telegramId) {
      await setUserMenuButton(Number(auth.user.telegramId), language, auth.user.id);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    captureError(error, 'settings', { api_route: '/api/settings' });
    return NextResponse.json(
      { error: 'Failed to update settings' },
      { status: 500 }
    );
  }
}

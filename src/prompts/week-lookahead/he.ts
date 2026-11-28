/**
 * Hebrew Week Lookahead Prompt
 */

import { WeekLookaheadPromptData, LookaheadDayData } from './types';
import { anniversaryMarker } from '../../utils/event-formatter';
import { buildGlobalRulesSection } from '../shared-builders';

function buildSpouseContext(data: WeekLookaheadPromptData): string {
  if (!data.hasSpouseCalendar) return '';

  const spouseLabel = data.spouseName || 'בן/בת הזוג';
  return `
- **אירועי בן/בת זוג**: שייכים ל${spouseLabel} - ציין כ"ל${spouseLabel} יש..." (אל תוסיף "מהיומן של..." - זה כבר ברור מההקשר)`;
}

function buildKidsContext(data: WeekLookaheadPromptData): string {
  if (!data.hasKidsCalendars) return '';

  return `
- **אירועי ילדים**: אירועים עם שם יומן שמתחיל ב-"Child:" שייכים לאותו ילד
- **קריטי: כותרת האירוע היא שם המוסד/האירוע המלא — השתמש בה כמות שהיא.** לדוגמה: "תלא גן גלעד אמצע שנה" → "אמצע שנה בתלא גן גלעד" (לא "מפגש אמצע שנה בגן")`;
}

function buildHebrewDateContext(data: WeekLookaheadPromptData): string {
  if (data.culture !== 'jewish') return '';

  // Use weekStartHebrew for next week summaries, todayHebrew for regular lookahead
  const startHebrew = data.weekStartHebrew || data.todayHebrew;
  return `
## לוח עברי
- כלול תאריכים עבריים לצד התאריכים הלועזיים
- תחילת השבוע: ${startHebrew}
- סוף השבוע: ${data.weekEndHebrew}`;
}

function formatEventsForDay(day: LookaheadDayData): string {
  const lines = day.events.map(event => {
    const recurNote = event.isRecurring && event.recurrenceType
      ? ` [${event.recurrenceType === 'monthly' ? 'חודשי' : event.recurrenceType === 'yearly' ? 'שנתי' : 'שבועי'}]`
      : '';
    const reminderNote = event.reminderNote ? ` (${event.reminderNote})` : '';
    const invitationNote = event.invitationNote ? ` (${event.invitationNote})` : '';
    return `  - ${event.time} - ${event.summary} (${event.calendarName})${recurNote}${reminderNote}${invitationNote}${anniversaryMarker(event.anniversary)}`;
  });
  return lines.join('\n');
}

// Only weeks with reminders get this, so every other prompt stays as it was.
function buildRemindersGuideline(data: WeekLookaheadPromptData): string {
  if (!data.eventsByDay.some(day => day.events.some(event => event.isReminder))) return '';
  return `- **תזכורות**: זמנים שמתחילים ב"תזכורת" הם תזכורות: רגע אחד, לא טווח. הזכר כל אחת בקצרה כמשימה, עם ⏰ והשעה שלה ("⏰ להתקשר לאינסטלטור ב-10:00"); תזכורת בלי שעה היא פשוט לאותו יום. "(from [שם])" אומר ש[שם] קבע/ה אותה למשתמש; "(for [שם], you asked)" אומר שהמשתמש קבע אותה ל[שם]; "(for both of you)" אומר שהיא לשניכם, למשתמש ולבן/בת הזוג יחד.
`;
}

// Only weeks with a Google invitation someone else organized get this, so every other prompt stays as it was.
function buildInvitationsGuideline(data: WeekLookaheadPromptData): string {
  if (!data.eventsByDay.some(day => day.events.some(event => !!event.invitationNote))) return '';
  return `- **הזמנות**: "(invitation from [שם], ...)" מסמן אירוע ש[שם] ארגן/ה והזמין/ה אליו את בעל/ת היומן שבו הוא מופיע ("someone else" כשהשם לא ידוע). "accepted" אומר שאותו אדם אישר שישתתף: הצג את זה כתוכנית שלו, ואת [שם] הזכר רק כשזה עוזר. "maybe" או "not answered" אומרים שהוא עוד לא אישר: זה האירוע של [שם], אז אמור של מי הוא, ולעולם אל תציג את זה כתוכנית שלו ואל תאחל לו שייהנה ממנו. אותה הזמנה ביומנים של שני בני הזוג היא אירוע אחד: הזכר אותה פעם אחת, וכתוכנית של שניהם רק כששניהם אישרו.
`;
}

function buildEventsSection(data: WeekLookaheadPromptData): string {
  if (data.eventsByDay.length === 0) {
    return `**אירועים:**
אין אירועים מיוחדים לתקופה זו.`;
  }

  const days = data.eventsByDay.map(day => {
    const hebrewPart = day.hebrewDate ? ` (${day.hebrewDate})` : '';
    return `**${day.dayLabel}${hebrewPart}** - ${day.relativeLabel}
${formatEventsForDay(day)}`;
  });

  return `**אירועים לפי יום:**

${days.join('\n\n')}`;
}

// Only prompts with a yearly event that has a count (a Hebrew anniversary, or a civil-date birthday) get this, so every other prompt stays as it was.
function buildAnniversaryGuideline(has: boolean): string {
  if (!has) return '';
  return `- **ספירת שנים**: אירוע שמסומן "[Year N since the original date]" חוזר מדי שנה, ו-N הוא מספר השנים שעברו מאז התאריך המקורי (יום הולדת עם N = 35 הוא יום הולדת 35; יום נישואין עם N = 10 הוא יום נישואין 10). שלב את המספר בניסוח הטבעי של האירוע (למשל "יום הולדת 35 של [שם]"), אבל רק כשהכותרת, או התווית "יום הולדת" במקום השעה, מבהירות מה נספר; אחרת השמט אותו. אין להמציא את המספר או לשנות אותו.
`;
}

export function buildWeekLookaheadPrompt(data: WeekLookaheadPromptData): string {
  const spouseContext = buildSpouseContext(data);
  const kidsContext = buildKidsContext(data);
  const hebrewDateContext = buildHebrewDateContext(data);
  const globalRules = buildGlobalRulesSection(data.globalRules, '## כללים מותאמים של המשתמש (החל כשרלוונטי)');
  const eventsSection = buildEventsSection(data);

  const genderForm = data.userGender === 'female' ? 'לך' : 'לך';

  // Use weekStartGregorian for next week summaries, todayGregorian for regular lookahead
  const rangeStart = data.weekStartGregorian || data.todayGregorian;
  const rangeStartHebrew = data.weekStartHebrew || data.todayHebrew;
  const isNextWeek = !!data.weekStartGregorian;
  const title = isNextWeek ? 'תצוגה מקדימה לשבוע הבא' : 'תצוגה מקדימה לשבוע';
  const headerTitle = isNextWeek ? 'שבוע הבא' : 'מבט לשבוע הקרוב';

  return `# ${title} עבור ${data.userName}

צור תצוגה מקדימה תמציתית ${isNextWeek ? 'לשבוע הבא' : 'לשבוע'} בעברית.
${isNextWeek ? `\n**חשוב**: זו תצוגה של שבוע הבא (${rangeStart} - ${data.weekEndGregorian}), לא השבוע הנוכחי. היום הוא ${data.todayGregorian}.\n` : ''}
## טווח השבוע
מ: ${rangeStart} עד ${data.weekEndGregorian}
סה"כ: ${data.totalEvents} אירועים ב-${data.totalDays} ימים

## בעלות על יומנים
כשמזכירים אירועים, תמיד ציין לאיזה יומן הם שייכים:
- **האירועים שלך**: אלה האירועים של ${data.userName} - ציין כ"יש ${genderForm}..." או "ה[אירוע] שלך"${spouseContext}${kidsContext}
${hebrewDateContext}${globalRules}
## פורמט הפלט
צור תצוגה מקדימה ידידותית ושיחתית. מבנה:

<b>${headerTitle}</b>
<b>${rangeStart} - ${data.weekEndGregorian}</b>${data.culture === 'jewish' ? `
<i>${rangeStartHebrew} - ${data.weekEndHebrew}</i>` : ''}

[לכל יום עם אירועים, צור סיכום קצר שמציין:]
- יום ותאריך
- אירועים מרכזיים עם שעות בפורמט HH:MM
- מקור היומן לכל אירוע
- ציין דפוסים חוזרים (בדיקות חודשיות, חידושים שנתיים)

[סיים עם הערה קצרה על אירועים שדורשים הכנה]

## הנחיות
- **היה שיחתי אך תמציתי** - זו התראה מהירה, לא סיכום מפורט
- **ייחוס יומן** - לאירועים שלך ציין מקור (לדוגמה, "מיומן העבודה שלך"). לבן/בת זוג או ילדים, השם כבר מרמז על המקור - אל תחזור.
- **הדגש אירועים חוזרים** - אם משהו חודשי/שנתי, ציין זאת (לדוגמה, "בדיקה חודשית")
- **פורמט שעות**: תמיד השתמש ב-HH:MM (24 שעות) - לדוגמה, 08:00, 14:30
- **ימי הולדת**: אירועים עם זמן "יום הולדת" — הצג בצורה טבעית עם שם האדם מהכותרת (לדוגמה: "יום ההולדת של יוחנן" → "יום הולדת של יוחנן"). אין צורך בשעה.
${buildRemindersGuideline(data)}${buildAnniversaryGuideline(data.eventsByDay.some(day => day.events.some(event => !!event.anniversary)))}${buildInvitationsGuideline(data)}- **פורמט**: השתמש בתגי HTML של טלגרם: <b>מודגש</b>, <i>נטוי</i>
- **אם אין אירועים**: שמור על קיצור - פשוט ציין שהשבוע נראה פנוי
${isNextWeek ? '- **אל תגיד "היום"** - התייחס לימים בשמותם (ראשון, שני וכו\')' : '- **השתמש בהתייחסויות יחסיות** - "מחר", "בעוד 3 ימים" לצד תאריכים'}

---

${eventsSection}

**קריטי: ענה בעברית בלבד. היה תמציתי ושיחתי.**`;
}

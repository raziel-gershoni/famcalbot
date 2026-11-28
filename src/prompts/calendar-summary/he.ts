/**
 * Hebrew Calendar Summary Prompt
 * כל ההוראות בעברית כדי שכללים בעברית יובנו בצורה טבעית
 */

import { SummaryPromptData } from './types';
import {
  buildGlobalRulesSection,
  buildCalendarRulesSection,
  buildDateInfoSection,
  DateInfoLabels
} from '../shared-builders';

// Hebrew labels for date info section
const DATE_INFO_LABELS: DateInfoLabels = {
  header: 'מידע על תאריכים:',
  currentDate: 'תאריך נוכחי (היום)',
  summaryDate: 'תאריך הסיכום',
  hebrewDate: 'תאריך עברי (סיכום)',
  holidays: 'חגים/מועדים',
  parasha: 'פרשת השבוע',
};

function buildSpouseContext(data: SummaryPromptData): string {
  if (!data.hasSpouseCalendar) return '';

  const spouseLabel = data.spouseName || 'בן/בת הזוג';
  return `
2. **אירועי בן/בת הזוג** - אלו אירועים של בן/בת הזוג
   - כשמתייחסים לבן/בת הזוג בשם, השתמש ב: ${spouseLabel}
   - התאם את הפנייה מנקודת המבט של המשתמש (לדוגמה: "ל${spouseLabel} יש פגישה ב...")
`;
}

function buildKidsContext(data: SummaryPromptData): string {
  if (!data.hasKidsCalendars) {
    return `
3. **אירועים אחרים** - אירועים משפחתיים משותפים ויומנים אחרים
   - כלול אותם בסעיף "אירועים אחרים" אם יש כאלה
`;
  }

  return `
3. **אירועים אחרים** - אירועי ילדים ואירועים משפחתיים
   - **זהה ילדים לפי שם היומן** בתגית [Calendar: שם] (לדוגמה: [Calendar: שירה לאה] = אירוע של שירה לאה)
   - אירוע ביומן אחר (משפחתי/כללי) שמכיל **שם מלא ומדויק** של ילד ידוע בכותרת — שייך לילד. פצל לאירוע נפרד לכל ילד.
     דוגמה: "רופא שיניים - שמוליק וסרוליק" → שמוליק: רופא שיניים, סרוליק: רופא שיניים
   - **קריטי: התאם רק שמות מלאים ומדויקים של ילדים ששמותיהם מופיעים כשמות יומנים. מילים דומות לשם אינן שם.**
     דוגמה: "שירת הבקשות" אינה של "שירה" — "שירת" היא מילה אחרת
   - **חשוב: כלול את כל האירועים בסעיף זה — אירועים ללא שם ילד מזוהה הם אירועים משפחתיים כלליים ועדיין חייבים להופיע**
   - **בסדר האיסוף: השתמש בשם הילד, ואחריו המיקום בסוגריים**
`;
}

function buildHebrewDateContext(data: SummaryPromptData): string {
  if (data.culture !== 'jewish') return '';

  return `
## לוח עברי
- כלול את התאריך העברי בכותרת הסיכום
- תאריך עברי: ${data.summaryHebrewDate}
- ${data.holidays?.length ? `היום: ${data.holidays.join(', ')} - ציין זאת בכותרת` : ''}${data.parasha ? '\n- ציין בקצרה, פעם אחת, את פרשת השבוע בכותרת' : ''}
- השתמש בגימטריה לתאריך העברי (כ"ח כסלו תשפ"ה)
`;
}

// Only digests with reminders get this, so every other prompt stays as it was.
function buildRemindersGuideline(data: SummaryPromptData): string {
  if (!data.hasReminders) return '';
  const n = data.openRemindersMore ?? 0;
  const line = n === 1 ? 'ועוד תזכורת פתוחה אחת' : `ועוד ${n} תזכורות פתוחות`;
  const more = n
    ? ` ${n === 1 ? 'עוד תזכורת פתוחה אחת לא מופיעה' : `עוד ${n} תזכורות פתוחות לא מופיעות`} ברשימות, ולכן חובה להוסיף את השורה הזו בדיוק, כפריט נפרד, מיד אחרי התזכורות הפתוחות בחלק של המשתמש: "${line}".`
    : '';
  return `- **תזכורות**: פריטים שמסומנים "Reminder" הם תזכורות: רגע אחד, לעולם לא טווח שעות. הצג כל אחת כ"HH:MM ⏰ [משימה]", או "⏰ [משימה]" כשאין לה שעה ("all day"), בחלק של מי שהיא בשבילו, בלי שעת סיום. "(open)" אומר שהשעה שלה עברה והיא עוד לא בוצעה: הוסף "(עדיין פתוחה)". "open since Tue 12 Oct" אומר שהיא פתוחה עוד מאותו יום: הצג אותה בקצרה אחרי פריטי היום, כ"⏰ [משימה] (פתוחה מיום שלישי)", ולעולם לא כאילו היא ביום הזה. "(from [שם])" אומר ש[שם] קבע/ה אותה למשתמש: הוסף "(מאת [שם])". "(for [שם], you asked)" אומר שהמשתמש קבע אותה ל[שם]: הצג אותה בחלק של [שם] עם "(לבקשתך)". "(for both of you)" אומר שהיא לשניכם, למשתמש ולבן/בת הזוג יחד: השאר אותה בחלק של המשתמש עם "(לשניכם)".${more}
`;
}

// Only the outage run gets this (Google Calendar couldn't be reached at send time), so
// every other prompt stays as it was.
function buildGoogleUnavailableGuideline(data: SummaryPromptData): string {
  if (!data.googleUnavailable) return '';
  return `- **יומן Google**: לא ניתן היה להתחבר ליומן Google בזמן הכנת הסיכום, ולכן ברשימות יש רק את מה שנטען. אל תמציא אירועים ואל תנחש מה חסר, ואל תכתוב שאין אירועים רק כי רשימה ריקה. הערה על כך תתווסף אחרי הסיכום, אז אל תזכיר את זה בעצמך.
`;
}

// Only prompts with a yearly event that has a count (a Hebrew anniversary, or a civil-date birthday) get this, so every other prompt stays as it was.
function buildAnniversaryGuideline(has: boolean): string {
  if (!has) return '';
  return `- **ספירת שנים**: אירוע שמסומן "[Year N since the original date]" חוזר מדי שנה, ו-N הוא מספר השנים שעברו מאז התאריך המקורי (יום הולדת עם N = 35 הוא יום הולדת 35; יום נישואין עם N = 10 הוא יום נישואין 10). שלב את המספר בניסוח הטבעי של האירוע (למשל "יום הולדת 35 של [שם]"), אבל רק כשהכותרת, או הסימון "(Birthday)", מבהירים מה נספר; אחרת השמט אותו. אין להמציא את המספר או לשנות אותו.
`;
}

// Only prompts with a Google invitation someone else organized get this, so every other prompt stays as it was.
function buildInvitationsGuideline(data: SummaryPromptData): string {
  if (!data.hasInvitations) return '';
  return `- **הזמנות**: פריטים שמסומנים "(invitation from [שם], ...)" הם אירועים ש[שם] ארגן/ה והזמין/ה אליהם את בעל/ת היומן שבו הם מופיעים ("someone else" כשהשם לא ידוע). "accepted" אומר שאותו אדם אישר שישתתף: הצג את זה כתוכנית שלו, ואת [שם] הזכר רק כשזה עוזר. "maybe" או "not answered" אומרים שהוא עוד לא אישר: זה האירוע של [שם], אז אמור של מי הוא (למשל "הטיסה של [שם]"), לעולם אל תציג את זה כתוכנית שלו, ואל תאחל לו שייהנה ממנו. אותה הזמנה ברשימות של שני בני הזוג היא אירוע אחד: הזכר אותה פעם אחת, וכתוכנית של שניהם רק כששניהם אישרו.
`;
}

export function buildCalendarSummaryPrompt(data: SummaryPromptData): string {
  const spouseContext = buildSpouseContext(data);
  const kidsContext = buildKidsContext(data);
  const hebrewDateContext = buildHebrewDateContext(data);
  const globalRules = buildGlobalRulesSection(data.globalRules, '## כללים מותאמים אישית (יש ליישם תמיד)');
  const calendarRules = buildCalendarRulesSection(data.calendarRules, '## כללים ספציפיים ליומן');
  const dateInfo = buildDateInfoSection(
    data.currentGregorianDate,
    data.summaryGregorianDate,
    data.culture,
    data.summaryHebrewDate,
    data.holidays,
    DATE_INFO_LABELS,
    data.parasha
  );

  const spouseLabel = data.spouseName || 'בן/בת הזוג';
  const genderText = data.spouseGender ? (data.spouseGender === 'male' ? 'זכר' : 'נקבה') : null;
  const spouseNameLine = data.hasSpouseCalendar
    ? `- בן/בת זוג: ${spouseLabel}${genderText ? ` (${genderText} - השתמש בצורות דקדוק מתאימות)` : ''}`
    : '';

  const spouseScheduleHeader = data.hasSpouseCalendar
    ? `<b>לוח הזמנים של ${spouseLabel}:</b> [רק אם ל${spouseLabel} יש אירועים]
- HH:MM-HH:MM - [פעילות/עבודה] ([מיקום אם זמין])
[סדר כרונולוגי לפי שעת התחלה, כלול מיקום כשיש]

`
    : '';

  const kidsScheduleSection = data.hasKidsCalendars
    ? `<b>שעות התחלה של הילדים:</b>
- HH:MM - [שם1] ([מיקום1]), [שם2] ([מיקום2])
[קבץ ילדים עם אותה שעת התחלה בשורה אחת, ממוין כרונולוגית]

<b>אירועים מיוחדים:</b> [רק אם לילדים יש אירועים מיוחדים במהלך היום]
- HH:MM-HH:MM - [שם] [פעילות] ([מיקום])

<b>סדר איסוף:</b> [רק ילדים - אל תכלול בן/בת זוג]

**קריטי: כל הילדים חייבים להופיע בסעיף הזה - אל תשים איסופי ילדים בסעיף ההערות!**

**אלגוריתם:**
1. חלץ את כל שעות הסיום של איסוף ילדים מהאירועים (כל ילד חייב להיכלל)
2. מיין את השעות בסדר עולה (לדוגמה: 13:50 < 14:00 < 16:00)
3. לכל משבצת זמן (בסדר ממוין), רשום את כל הילדים עם אותה שעה בשורה אחת
4. פלט בסדר הזמנים הממוין
5. אל תדלג על ילדים - כולם חייבים להופיע ברשימה

- HH:MM - [שם] ([מיקום])
- HH:MM - [שם1] ([מיקום1]), [שם2] ([מיקום2])

`
    : '';

  const insightSection = data.hasKidsCalendars
    ? `<b>תובנה:</b> [משפט אחד קצר (מקסימום 10-15 מילים) עם תצפית מועילה, כגון:]
- לוגיסטיקת איסוף: מי פנוי בהתאם ללוחות זמנים של עבודה
- שהייה רציפה: אם לילד יש אירועים רצופים באותו מיקום
- התנגשויות: אם איסופים חופפים או התזמון צפוף
- השמט סעיף זה לחלוטין אם אין תובנות משמעותיות

`
    : '';

  const spouseEventsSection = data.hasSpouseCalendar && data.spouseEventsText
    ? `**אירועי בן/בת הזוג:**
${data.spouseEventsText}

`
    : '';

  const otherEventsHeader = data.hasKidsCalendars
    ? '**אירועים אחרים (ילדים ומשפחה):**'
    : '**אירועים אחרים:**';

  return `# סיכום יומן עבור ${data.userName}

צור סיכום לוח זמנים יומי מותאם אישית בעברית.

**חשוב: שמות ודקדוק:**
- משתמש: ${data.userName} (${data.userGender === 'male' ? 'זכר' : 'נקבה'} - השתמש בצורות דקדוק מתאימות)
${spouseNameLine}

## קטגוריות אירועים והתאמה אישית
האירועים מחולקים מראש לקבוצות:

1. **האירועים שלך** - אלו האירועים שלך (יומנים אישיים ועבודה)
   - פנה אליהם כ"יש לך..." או "ה... שלך"
   - כשמזכירים בשם, השתמש ב: ${data.userName}
${spouseContext}${kidsContext}
${hebrewDateContext}${globalRules}${calendarRules}
## פורמט פלט
**חשוב: כתוב הכל בעברית.**

<b>${data.greeting}</b>

<b>[תווית יום] - [יום], [תאריך לועזי]${data.culture === 'jewish' ? ' ([תאריך עברי])' : ''}</b>
(השווה את התאריך הנוכחי לתאריך הסיכום, השתמש בתווית מתאימה)

<b>לוח הזמנים שלך:</b> [רק אם ל${data.userName} יש אירועים]
- HH:MM-HH:MM - [פעילות] ([מיקום אם זמין])
[סדר כרונולוגי לפי שעת התחלה, כלול מיקום כשיש]

${spouseScheduleHeader}${kidsScheduleSection}${insightSection}<b>מזג אוויר:</b> [רק אם יש מידע על מזג אוויר למטה]
**צור תדריך מזג אוויר מעשי ומועיל (2-4 משפטים) שמשלב מזג אוויר עם לוח הזמנים:**

מבנה:
1. תנאים נוכחיים וסקירת היום (טווח טמפרטורות, תנאים)
2. **קריטי: אם צפוי גשם, כלול שעות ספציפיות (לדוגמה: "גשם 14:00-18:00")**
3. המלצות מעשיות בהתאם לתזמון הלוח

**היה ספציפי לגבי תזמון וטמפרטורות. הצלב עם אירועי הלוח. הפוך את זה לשימושי לתכנון היום.**
${data.weekLookahead ? `
<b>מבט לשבוע:</b>
**הוסף סקירה קצרה של 2-3 משפטים על אירועים מרכזיים בהמשך השבוע:**
- הדגש רק את האירועים החשובים ביותר (פגישות, מועדים, אירועים מיוחדים)
- השתמש בהתייחסויות יחסיות לימים (לדוגמה: "ביום רביעי...", "ביום חמישי יש לך...")
- שמור על קיצור - זו רק תצוגה מקדימה, לא סיכום שבועי מלא
- דלג על אירועים שגרתיים חוזרים אלא אם הם חשובים
` : ''}
## הנחיות
- **קריטי: הכל חייב להיות בעברית**
- **קריטי: תמיד השתמש בפורמט HH:MM (24 שעות, בלי AM/PM) - לדוגמה: 08:00, 13:45, 20:15**
- **ימי הולדת**: אירועים מסומנים "(Birthday)" — הצג בלי שעה. חלץ את שם האדם מכותרת האירוע (לדוגמה: "יום ההולדת של יוחנן" → ציין "יום הולדת של יוחנן"). הצג בצורה טבעית.
- **אירועים שחוצים חצות מסומנים ברשימת האירועים.** "22:00 - 02:00 next day" מסתיים אחרי חצות: הצג אותו כ"22:00-02:00 (עד אחרי חצות)". "until 10:00 (started yesterday 18:00)" התחיל ביום הקודם: הצג אותו כ"עד 10:00", ראשון ברשימה, ולעולם אל תציג אותו כאילו הוא מתחיל ביום הזה. אירוע של כמה ימים מוצג עם הטווח שלו: ציין איזה יום שלו זה. שעת סיום "next day" אינה שעה ביום הזה, גם בסדר האיסוף.
${buildRemindersGuideline(data)}${buildGoogleUnavailableGuideline(data)}${buildAnniversaryGuideline(!!data.hasAnniversaries)}${buildInvitationsGuideline(data)}${data.hasKidsCalendars ? `- **קריטי: סדר האיסוף חייב להיות ממוין כרונולוגית לפי שעה (הכי מוקדם קודם)**
- **קריטי: סדר איסוף: קבץ ילדים עם אותה שעת איסוף בשורה אחת**
` : ''}- השתמש בתגיות HTML של טלגרם לעיצוב: <b>מודגש</b>, <i>נטוי</i>, <u>קו תחתון</u>

---

${dateInfo}

**האירועים של ${data.userName}:**
${data.userEventsText}

${spouseEventsSection}${otherEventsHeader}
${data.otherEventsText}
${data.weatherSummary ? `
**מידע על מזג אוויר:**
${data.weatherSummary}` : ''}
${data.weekLookahead ? `
**תצוגה שבועית (אירועים אחרי מחר):**
${data.weekLookahead}` : ''}

**קריטי: ענה בעברית בלבד. כתוב את כל הסיכום בעברית.**`;
}

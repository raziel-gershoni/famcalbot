// What the Privacy Policy and the Terms say about asking the bot about your calendar (spec
// docs/superpowers/specs/2026-12-17-calendar-questions-design.md §8, approved by the owner 2026-12-17): where each sentence
// goes in messages/<lang>.json and what it says; smoke-calendar-question-legal holds the messages to it. The AI, use and
// Gemini lines that also say what Ask in a chat sends are pinned whole by legal-ask.ts's A7, A2 and A3; here, only this
// feature's words in them.
//
// The texts are binding, owner-approved wording (CLAUDE.md): they change only on the owner's word, in all three languages
// at once, with a new LEGAL_UPDATED (src/site/legal.ts). Russian is written here with plain spaces (see legal-ask.ts).

import type { Locale, PushLegalOp } from './legal-push';

/** The thirteen edits in each language: the Terms' service item (Q1), plan lines (Q2-Q4) and AI line (Q5), then the Privacy Policy's use (Q6) and Gemini lines (Q7, Q8), the Terms' line on what the AI writes (Q9), and the Terms' service item (Q10) and plan lines (Q11-Q13) on adding events, which name typed messages since 2026-12-25 (docs/superpowers/specs/2026-12-25-typed-events-design.md §3, with "typed events" in Q6 and Q7). Q8 and Q9 changed 2026-12-18, when the model began to word the answers (spec §14.6); Q6-Q8 changed 2026-12-19, when the reader began to read the next two weeks and typed changes; Q8 changed 2026-12-20, when it named the week back, the day named and the open reminders the matcher also sends (owner 2026-12-20) (docs/superpowers/specs/2026-12-19-calendar-aware-reader-design.md §4). */
export const QUESTIONS_LEGAL: Record<Locale, PushLegalOp[]> = {
  en: [
    { id: 'Q1', doc: 'terms', path: 'service.blocks.4.2', kind: 'item', shifts: 'asking when you’re free from another chat;', text: 'asking the bot what’s on your calendar and when;' },
    { id: 'Q2', doc: 'terms', path: 'plans.blocks.3.0.items.5', kind: 'whole', text: 'no asking the bot about your calendar, or when you’re free from another chat.' },
    { id: 'Q3', doc: 'terms', path: 'plans.blocks.3.1.items.5', kind: 'whole', text: 'no asking the bot about your calendar, or when you’re free from another chat.' },
    { id: 'Q4', doc: 'terms', path: 'plans.blocks.3.2.items.4', kind: 'whole', text: 'asking the bot about your calendar, and when you’re free from another chat.' },
    { id: 'Q5', doc: 'terms', path: 'ai.blocks.1.0', kind: 'insert', before: 'and the day and the people you ask about in another chat;', text: 'the questions you ask the bot,' },
    { id: 'Q6', doc: 'privacy', path: 'use.blocks.0.1', kind: 'insert', before: 'and the message you ask about', text: 'typed events, reminders, changes and questions,' },
    { id: 'Q7', doc: 'privacy', path: 'processors.blocks.1.0.items.0', kind: 'insert', before: 'and a message you ask about in another chat', text: 'typed events, reminders, changes and questions,' },
    { id: 'Q8', doc: 'privacy', path: 'processors.blocks.1.0.items.1', kind: 'whole', text: 'your calendar names, your family members’ names and your events: with a voice note or a typed message, from a week back to two weeks ahead, or on the day you name, and reminders not yet done, so it can tell which event you mean; with a question, from three months back to a year ahead, so it can find what you ask about and write the answer;' },
    { id: 'Q9', doc: 'terms', path: 'ai.blocks.1.1', kind: 'whole', text: 'write your briefings, the voice show and the bot’s answers to your questions;' },
    { id: 'Q10', doc: 'terms', path: 'service.blocks.4.1', kind: 'whole', text: 'adding events from typed messages, photos, PDFs and forwarded messages;' },
    { id: 'Q11', doc: 'terms', path: 'plans.blocks.3.0.items.3', kind: 'whole', text: 'no adding events by voice, typed message, photo, PDF or forwarded message;' },
    { id: 'Q12', doc: 'terms', path: 'plans.blocks.3.1.items.3', kind: 'whole', text: 'no adding events by voice, typed message, photo, PDF or forwarded message;' },
    { id: 'Q13', doc: 'terms', path: 'plans.blocks.3.2.items.2', kind: 'whole', text: 'adding events by voice, typed message, photo, PDF or forwarded message;' },
  ],
  he: [
    { id: 'Q1', doc: 'terms', path: 'service.blocks.4.2', kind: 'item', shifts: 'שאלה מתוך צ׳אט אחר מתי אתם פנויים;', text: 'שאלות לבוט מה יש לכם ביומן ומתי;' },
    { id: 'Q2', doc: 'terms', path: 'plans.blocks.3.0.items.5', kind: 'whole', text: 'בלי שאלות לבוט על היומן שלכם, וגם לא שאלה מתוך צ׳אט אחר מתי אתם פנויים.' },
    { id: 'Q3', doc: 'terms', path: 'plans.blocks.3.1.items.5', kind: 'whole', text: 'בלי שאלות לבוט על היומן שלכם, וגם לא שאלה מתוך צ׳אט אחר מתי אתם פנויים.' },
    { id: 'Q4', doc: 'terms', path: 'plans.blocks.3.2.items.4', kind: 'whole', text: 'שאלות לבוט על היומן שלכם, ושאלה מתוך צ׳אט אחר מתי אתם פנויים.' },
    { id: 'Q5', doc: 'terms', path: 'ai.blocks.1.0', kind: 'insert', before: 'ואת היום והאנשים שאתם שואלים עליהם בצ׳אט אחר;', text: 'את השאלות שאתם שואלים את הבוט,' },
    { id: 'Q6', doc: 'privacy', path: 'use.blocks.0.1', kind: 'insert', before: 'וההודעה שאתם שואלים עליה', text: 'אירועים, תזכורות, שינויים ושאלות שמקלידים,' },
    { id: 'Q7', doc: 'privacy', path: 'processors.blocks.1.0.items.0', kind: 'insert', before: 'וגם הודעה שאתם שואלים עליה בצ׳אט אחר', text: 'והאירועים, התזכורות, השינויים והשאלות שאתם מקלידים,' },
    { id: 'Q8', doc: 'privacy', path: 'processors.blocks.1.0.items.1', kind: 'whole', text: 'את שמות היומנים שלכם, את שמות בני המשפחה ואת האירועים שלכם: עם הודעה קולית או הודעה מוקלדת, משבוע אחורה ועד שבועיים קדימה, או ביום שציינתם, וגם תזכורות שעוד לא בוצעו, כדי שיוכל להבין לאיזה אירוע אתם מתכוונים; עם שאלה, משלושה חודשים אחורה ועד שנה קדימה, כדי שיוכל למצוא את מה שאתם שואלים עליו ולכתוב את התשובה;' },
    { id: 'Q9', doc: 'terms', path: 'ai.blocks.1.1', kind: 'whole', text: 'לכתוב את הסיכומים שלכם, את התוכנית הקולית ואת התשובות של הבוט לשאלות שלכם;' },
    { id: 'Q10', doc: 'terms', path: 'service.blocks.4.1', kind: 'whole', text: 'הוספת אירועים מהודעות מוקלדות, מתמונות, מקובצי PDF ומהודעות מועברות;' },
    { id: 'Q11', doc: 'terms', path: 'plans.blocks.3.0.items.3', kind: 'whole', text: 'בלי הוספת אירועים בקול, בהודעה מוקלדת, מתמונה, מ־PDF או מהודעה מועברת;' },
    { id: 'Q12', doc: 'terms', path: 'plans.blocks.3.1.items.3', kind: 'whole', text: 'בלי הוספת אירועים בקול, בהודעה מוקלדת, מתמונה, מ־PDF או מהודעה מועברת;' },
    { id: 'Q13', doc: 'terms', path: 'plans.blocks.3.2.items.2', kind: 'whole', text: 'הוספת אירועים בקול, בהודעה מוקלדת, מתמונה, מ־PDF או מהודעה מועברת;' },
  ],
  ru: [
    { id: 'Q1', doc: 'terms', path: 'service.blocks.4.2', kind: 'item', shifts: 'вопрос из другого чата о том, когда вы свободны;', text: 'вопросы боту о том, что и когда у вас в календаре;' },
    { id: 'Q2', doc: 'terms', path: 'plans.blocks.3.0.items.5', kind: 'whole', text: 'без вопросов боту о вашем календаре и из другого чата о том, когда вы свободны.' },
    { id: 'Q3', doc: 'terms', path: 'plans.blocks.3.1.items.5', kind: 'whole', text: 'без вопросов боту о вашем календаре и из другого чата о том, когда вы свободны.' },
    { id: 'Q4', doc: 'terms', path: 'plans.blocks.3.2.items.4', kind: 'whole', text: 'вопросы боту о вашем календаре и из другого чата о том, когда вы свободны.' },
    { id: 'Q5', doc: 'terms', path: 'ai.blocks.1.0', kind: 'insert', before: 'а также день и людей, о которых вы спрашиваете в другом чате;', text: 'ваши вопросы боту,' },
    { id: 'Q6', doc: 'privacy', path: 'use.blocks.0.1', kind: 'insert', before: 'и сообщение, о котором вы спрашиваете', text: 'события, напоминания, изменения и вопросы, введённые текстом,' },
    { id: 'Q7', doc: 'privacy', path: 'processors.blocks.1.0.items.0', kind: 'insert', before: 'а также сообщение, о котором вы спрашиваете в другом чате', text: 'события, напоминания, изменения и вопросы, введённые текстом,' },
    { id: 'Q8', doc: 'privacy', path: 'processors.blocks.1.0.items.1', kind: 'whole', text: 'названия ваших календарей, имена членов семьи и ваши события: с голосовым или текстовым сообщением — с недели назад до двух недель вперёд или в названный вами день, а также ещё не выполненные напоминания, чтобы понять, какое событие вы имеете в виду; с вопросом — с трёх месяцев назад до года вперёд, чтобы найти то, о чём вы спрашиваете, и составить ответ;' },
    { id: 'Q9', doc: 'terms', path: 'ai.blocks.1.1', kind: 'whole', text: 'составлять ваши сводки, радиошоу и ответы бота на ваши вопросы;' },
    { id: 'Q10', doc: 'terms', path: 'service.blocks.4.1', kind: 'whole', text: 'добавление событий по текстовым сообщениям, фото, PDF и пересланным сообщениям;' },
    { id: 'Q11', doc: 'terms', path: 'plans.blocks.3.0.items.3', kind: 'whole', text: 'без добавления событий голосом, текстовым сообщением, по фото, PDF или пересланному сообщению;' },
    { id: 'Q12', doc: 'terms', path: 'plans.blocks.3.1.items.3', kind: 'whole', text: 'без добавления событий голосом, текстовым сообщением, по фото, PDF или пересланному сообщению;' },
    { id: 'Q13', doc: 'terms', path: 'plans.blocks.3.2.items.2', kind: 'whole', text: 'добавление событий голосом, текстовым сообщением, по фото, PDF или пересланному сообщению;' },
  ],
};

/** The strings the 'whole' edits replace, as the messages held them before (2026-12-16, Q8 and Q9 before 2026-12-18, Q8 before 2026-12-19 and 2026-12-20, Q10-Q13 before 2026-12-25), so none survives. */
export const QUESTIONS_LEGAL_REPLACED: Record<Locale, string[]> = {
  en: [
    'no asking when you’re free from another chat.',
    'asking when you’re free from another chat.',
    'your calendar names, your family members’ names and your recent events, so it can match what you ask;',
    'your calendar names, your family members’ names and your events (for a question, from three months back to a year ahead), so it can match what you ask;',
    'write your briefings and the voice show;',
    'your calendar names, your family members’ names and your events (for a question, from three months back to a year ahead), so it can find what you ask about and write the answer;',
    'your calendar names, your family members’ names and your events: with a voice note or a typed message, the next two weeks, so it can tell which event you mean; with a question, from three months back to a year ahead, so it can find what you ask about and write the answer;',
    'adding events from photos, PDFs and forwarded messages;',
    'no adding events by voice, photo, PDF or forwarded message;',
    'adding events by voice, photo, PDF or forwarded message;',
  ],
  he: [
    'בלי שאלה מתוך צ׳אט אחר מתי אתם פנויים.',
    'שאלה מתוך צ׳אט אחר מתי אתם פנויים.',
    'את שמות היומנים שלכם, את שמות בני המשפחה ואת האירועים האחרונים שלכם, כדי שיוכל להתאים אליהם את מה שאתם מבקשים;',
    'את שמות היומנים שלכם, את שמות בני המשפחה ואת האירועים שלכם (לשאלה: משלושה חודשים אחורה ועד שנה קדימה), כדי שיוכל להתאים אליהם את מה שאתם מבקשים;',
    'לכתוב את הסיכומים שלכם ואת התוכנית הקולית;',
    'את שמות היומנים שלכם, את שמות בני המשפחה ואת האירועים שלכם (לשאלה: משלושה חודשים אחורה ועד שנה קדימה), כדי שיוכל למצוא את מה שאתם שואלים עליו ולכתוב את התשובה;',
    'את שמות היומנים שלכם, את שמות בני המשפחה ואת האירועים שלכם: עם הודעה קולית או הודעה מוקלדת, את השבועיים הקרובים, כדי שיוכל להבין לאיזה אירוע אתם מתכוונים; עם שאלה, משלושה חודשים אחורה ועד שנה קדימה, כדי שיוכל למצוא את מה שאתם שואלים עליו ולכתוב את התשובה;',
    'הוספת אירועים מתמונות, מקובצי PDF ומהודעות מועברות;',
    'בלי הוספת אירועים בקול, מתמונה, מ־PDF או מהודעה מועברת;',
    'הוספת אירועים בקול, מתמונה, מ־PDF או מהודעה מועברת;',
  ],
  ru: [
    'без вопросов из другого чата о том, когда вы свободны.',
    'вопросы из другого чата о том, когда вы свободны.',
    'названия ваших календарей, имена членов семьи и ваши недавние события — чтобы сопоставить с ними вашу просьбу;',
    'названия ваших календарей, имена членов семьи и ваши события (для вопроса — с трёх месяцев назад до года вперёд) — чтобы сопоставить с ними вашу просьбу;',
    'составлять ваши сводки и радиошоу;',
    'названия ваших календарей, имена членов семьи и ваши события (для вопроса — с трёх месяцев назад до года вперёд) — чтобы найти то, о чём вы спрашиваете, и составить ответ;',
    'названия ваших календарей, имена членов семьи и ваши события: с голосовым или текстовым сообщением — на ближайшие две недели, чтобы понять, какое событие вы имеете в виду; с вопросом — с трёх месяцев назад до года вперёд, чтобы найти то, о чём вы спрашиваете, и составить ответ;',
    'добавление событий по фото, PDF и пересланным сообщениям;',
    'без добавления событий голосом, по фото, PDF или пересланному сообщению;',
    'добавление событий голосом, по фото, PDF или пересланному сообщению;',
  ],
};

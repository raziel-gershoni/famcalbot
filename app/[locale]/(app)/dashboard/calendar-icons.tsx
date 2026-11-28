// The two calendars' marks (owner 2026-11-28): the Month bar's Hebrew months switch shows the Hebrew one ("1 looks
// perfect"), and the date sheet's Gregorian | Hebrew switch shows both beside their words ("B"), so a person learns
// the bar's mark where it stands next to "Hebrew". lucide only: Calendar1 for Gregorian, Calendar with "א" on its page
// for Hebrew. Both aria-hidden: the word beside it, or the button's label, names them.

import { Calendar, Calendar1 } from 'lucide-react';

/** The first Hebrew letter, the same in every language. */
const HEBREW_MARK = 'א';

/** lucide Calendar with "א" on its page: 24 px, so the 11 px letter sits centred under the header line (y 9 … 21). */
export function HebrewCalendarIcon() {
  return (
    <Calendar size={24} aria-hidden="true" focusable="false">
      <text x="12" y="18.6" textAnchor="middle" fontSize="11" fontWeight="700" fill="currentColor" stroke="none">
        {HEBREW_MARK}
      </text>
    </Calendar>
  );
}

/** lucide Calendar1, the Gregorian side's mark: a day number where the Hebrew one has its letter. */
export function GregorianCalendarIcon() {
  return <Calendar1 size={24} aria-hidden="true" focusable="false" />;
}

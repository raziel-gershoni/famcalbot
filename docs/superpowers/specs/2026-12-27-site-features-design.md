# The public site, brought up to date with the features

Owner, 2026-12-27: "update the public website with latest features" (before the famcal.bot address move, so Google re-reads a site that
says what the app does). The site was last brought up to date on 2026-11-30.

## What was wrong or missing (checked against the code that runs, per app)

- Missing: questions about one's own calendar, typed and forwarded events, changes by voice or text, Fill from text, the partner's
  notes, places that open a map, the full forecast, the fasts' times, the zmanim circle and `/zman`.
- No longer true: "a sun button" (its icon changes, so no text names it), WhatsApp summaries as a short notice only (they come in full
  within 24 hours of the person's message), "yahrzeits" (withdrawn 2026-10-21), the pause "until nightfall" (it is until Shabbat or
  Yom Tov ends by the person's custom), "messages can go to both" (summaries can), dust as "haze" in Hebrew.
- "Adding from a photo is on Telegram" is said of the bot now ("sending the bot a photo"): in the calendar itself anyone with Pro can.
- The header's links broke into two and three lines on every computer in English and Russian since Rubik (2026-12-21), and the Russian
  page slid sideways from 960 to 996 px.

## What it says now

- **The day's zmanim in one circle**: a section of its own after How it works, because it is the one thing a visitor can use at once.
  Its picture is drawn in the screen's own colours (`components/site/ZmanCircle.tsx`, no client code), with no city and no times, and
  leads to `/zman` like its button. The sun goes along the ring as the page is scrolled (a scroll timeline; still under reduced motion or
  where a browser has none). D1 of the sky revamp holds: the page itself has no sky, only this picture of the app's screen.
- **What it does**: a Questions group (Pro) with a sample question and answer from the sample family; three more lines on adding; the
  partner's notes and the map in Calendar; the zmanim line with the circle and the fasts.
- **Telegram or WhatsApp**: rows for typing and for questions; the WhatsApp summary's two ways.
- **Plans**: Pro lists questions about the calendar beside asking from another chat (one switch, `askInChat`).
- The zmanim index links the circle; `/zman` stays out of search and out of the sitemap (its spec).
- The blog post's three stale sentences. The Terms and the Privacy Policy are untouched.

Not said: browser notifications (off until the VAPID keys are set) and event alerts (`OFF_SITE`).

## Held by

`scripts/smoke-site-landing.ts` (G3b, G10, G15-G17), `smoke-site-chrome.ts` (H5, the header), `smoke-site-truth.ts` (T1, with the two
withdrawn claims).

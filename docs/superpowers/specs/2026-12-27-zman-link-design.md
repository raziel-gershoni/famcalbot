# One link to the zmanim screen: zehayom.app/zman

Owner, 2026-12-27: "is it possible to make a link that can decide where it goes? so there is only one link?", then "ok" to this. A page
cannot know whether Telegram is installed (on iPhone trying shows an error, on Android an app opens only after a tap, and Telegram's own
page is a dead end without it), so the link is the web's and moves into Telegram only where it was opened from there.

## 1. Where it goes

| Opened from | What happens |
|---|---|
| A browser that is signed in | the home, on the circle, at the person's own place (`sendSignedInHome`, shared with /dashboard) |
| Telegram's own browser (a link tapped in a chat) | the app inside Telegram (`t.me/<bot>?startapp=zmanim`), once in a tab, with no browser left under it |
| Anywhere else | the visitor's circle, at this address (docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md) |

`t.me/<bot>?startapp=zmanim` and `/dashboard?open=zmanim` keep working. The page is `app/[locale]/(link)/zman/page.tsx`: /dashboard's own
way without a user (`TelegramDashboardRedirect`), with the link given by the address (`opens`).

**It waits for nothing of Telegram's.** Next starts a page of the Mini App only after telegram-web-app.js came or failed, and where
telegram.org is silently blocked (a filtered line, a country) neither happens for minutes. So the link has a root layout of its own,
`(link)/layout.tsx`, the Mini App's without that script. (`/dashboard?open=zmanim` still waits.)

**On the Home Screen** it opens here again, under the zmanim's name: its own manifest, `/zman-manifest/<locale>.webmanifest`.

How Telegram's browser is told, and why a page may move from it with no tap, is in `src/lib/telegram-browser.ts`, read from both apps'
source (iOS 13.5, Android 13.4.6). The first time a person opens any app of the bot, Telegram asks them once. Someone who chose Safari
or Chrome in Telegram's settings gets the visitor's circle there.

**No browser is left under the app** (owner 2026-12-27, on an iPhone: "it opens the browser in app first and only then the app with the
proper page. meaning when i close the app there is a browser to close too"). That the browser shows first cannot be helped: Telegram
decides by the address, before the page says anything (only a `t.me` link opens the app at once). What stays behind can:

- iPhone: Telegram puts the page down as a bar before it opens a `t.me` link, but not when the address holds `domain=oauth`, so the move
  carries it. The browser stays an ordinary screen then, and opening the bot's chat drops it. `window.close()` is wrong there: a page
  that is a bar already is forgotten without its bar being taken away, and no tap closes that one.
- Android: the page closes itself half a second after the move; the app is a window of its own.
- iPad and the Mac's app: as before, the page stays under the app.

All of it is Telegram's own behaviour, not promised anywhere; if it changes on iPhone, the bar is back and nothing else.

The move is made once in a tab. A page closed or dropped is opened anew by the next tap. Where Telegram shows a page it kept (Android,
swiped down before the move), the person sees the visitor's circle and the city sheet's line (§2) is the way on.

## 2. For a person who has an account in Telegram and opens it elsewhere

They see a guessed city. One line in the city sheet, where a wrong city brings them: "Already use ZeHayom? Open in Telegram"
(`visitor.hasAccount`, `visitor.openInTelegram`; in a browser only). The drawing itself stays clean.

## 3. The preview in a chat

Its own title, words (`zmanimSite.link`) and picture, `/og/zman-<locale>.png` (src/site/og-zman.tsx): the circle as the screen opens it,
Hebrew mirrored, with the zmanim's name and the short address in the middle, where a square crop keeps them. No city and no times, so it
is never wrong. The language is the address's: `/he/zman` and `/ru/zman` name theirs, `/zman` goes by what the asking app says it
prefers (English when it says nothing). Kept out of search, like every page of that layout; the city pages are the ones to find.

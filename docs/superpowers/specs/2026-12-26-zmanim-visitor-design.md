# The zmanim screen for someone without an account

Owner, 2026-12-26: "let's do this. how complicated? will the link stay the same?", then yes to both decisions below. It is version B of
docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §5: that screen, its wording and its owner's rulings are settled and stay.

## 1. What a person gets

- **The same links:** `t.me/<bot>?startapp=zmanim` and `/dashboard?open=zmanim`. An account sees its own place. Anyone else (no
  account, or a browser that is not signed in) gets the visitor's screen instead of the gate's card. A suspended account keeps the card.
- **The visitor's screen** is the zmanim screen itself, as a page: the circle first (the list where there is no circle), the two arrows,
  Watch and Study, the date sheet. Nothing closes it: there is no home under it. Telegram's Back shows only while the date sheet or the
  city sheet is open, and closes that.
- **It opens at once on a guessed city** (owner's decision 1): the one the device used last, else the listed city of the device's time
  zone (in Israel Jerusalem), else no guess: a card asks for a city, with the city sheet already open. The custom is the city's default
  (Sephardi in Israel, Ashkenazi abroad, the public pages' rule) until the person picks one.
- **The line under the title** ("Jerusalem · Sephardi") is a button that opens the city sheet. It is in sight at every level and on
  every phone: on a short one, where the circle has no room for it under the title, it takes the title's place there.
- **The city sheet:** the three customs, "Find the nearest city" (found on the device, src/site/near-city.ts), a search and the 135
  cities by country. A city closes the sheet; a custom applies at once and leaves it open. The day and the level stay.
- **Kept on the device only:** the city and the custom, if the person picked any (`zehayom:zmanPlace:v1`). The server stores nothing.
- **Join**, one small button in the empty top corner at every level: in Telegram the bot's chat (Start), in a browser the website's
  home page in the page's language. In a browser the brand's name stands over the drawing, in the strip that Telegram's buttons take in Telegram.
- **The language:** in Telegram the person's Telegram language when it is one of ours (BotFather's link opens /en), by one full page
  load; in a browser the proxy's.
- **The Jewish calendar switched off** (owner's decision 2): the link opens the circle for that account too, at its own place. There is
  still no clock button, and closing it leaves the home.

Not here: sharing pictures, a link from the city pages, notifications, a place that is not a listed city.

## 2. The days: `GET /api/zmanim/city`

`?city=<slug>&from=<yyyy-MM-dd>&days=<1..14>[&community=<sephardi|ashkenazi|chabad>]`, no credential. It answers `ZmanimDaysResponse`,
each day what `GET /api/zmanim` answers for a range, counted by the same functions (`zmanDayForPlace`, `zmanDayCounts`) at the city's
point and height (`cityPlace`), with a memo of its own per request and `quiet: true` (never the process memo, never a log line). No
`community`: the city's default, and the answer says which. The place is a third kind: `{ source: 'city', slug }` (the client words it).

- 400 for a city that is not listed, a range that is not one or a community that is not one of the three; the picker's years, as the signed route.
- 429 with Retry-After past the limit: 300 requests a minute from one address, in memory, by page-limit.ts's own counter (one more
  state, its own number): a phone company puts many people behind one address, and an open costs two or three requests.
- No database, no Redis, no log of an address, a city or a day. `Cache-Control: public, max-age=3600`: the days of a city do not change.

## 3. Interfaces

```ts
// src/lib/calendar-view/zmanim-list.ts (client-safe)
place: { source: 'saved'; name: string } | { source: 'zone' } | { source: 'city'; slug: string } | null;   // ZmanimListResponse
type ZmanCommunity = ZmanimListResponse['community'];
interface CityAsk { slug: string; community: ZmanCommunity | null }          // null: the city's default
fetchCityZmanimRange(ask: CityAsk, from: string, days: number): Promise<ZmanimRangeOutcome>   // beside fetchZmanimRange, one reader

// src/site/zmanim/city-days.ts (server)
cityDayRange(city: City, community: ZmanimCommunity | null, from: string, days: number): ZmanimCountedDay[]

// src/lib/page-limit.ts
cityDaysVerdict(address: string | null, now: number): CityPageVerdict          // CITY_DAYS_LIMIT = 300

// src/site/city-guess.ts (client-safe)
guessCity(deviceZone: string, cities?: readonly City[]): City | null

// src/lib/calendar-view/home-storage.ts
ZMAN_PLACE_KEY = 'zehayom:zmanPlace:v1'; readZmanPlace(): CityAsk | null; writeZmanPlace(ask: CityAsk): void   // '<slug>' or '<slug> <community>'

// src/lib/zman-levels/engine.ts, ZmanLevelsOptions
onPickPlace?: () => void                                                       // given: the place's line is a button (words.changePlace)

// app/[locale]/(app)/dashboard/ZmanimSheet.tsx
load: (from: string, days: number) => Promise<ZmanimRangeOutcome>              // one function for the screen's life; userId goes
visitor?: {
  /** What the days are asked by; another one asks for them again round the day on the screen, and the old days stay until they come. */
  askedBy: string;
  onPickPlace: () => void;
  /** Stands where Close would. */
  end: ReactNode;
  /** Stands over the drawing at every level, in the ink of the sky under it: the brand's name, in a browser. */
  top?: ReactNode;
  /** The date sheet opened or closed: the page shows Telegram's Back while one is open (cancelRef closes it). */
  onPicking: (isOpen: boolean) => void;
}                                                                              // given: a page, not a dialog; onClose and onOpenSettings are not

// components/app-ui/AppScreen.tsx
ownSky?: { times: SkyTimes; zone: string } | null                              // given (null too): this sky, and the device's stored one is never read

// app/[locale]/(app)/dashboard/ZmanimVisitor.tsx, a chunk of its own
<ZmanimVisitor locale links inTelegram />
```

`TelegramDashboardRedirect` and `PageGate` draw `ZmanimVisitor` in place of `NoCredentialCard` when `pendingHomeLink() === 'zmanim'` and
the answer was "no Telegram user" or 401/404 (never 403). They only look at the link: a reload shows the screen again.

## 4. Words

| Key (`calendarHome.zmanim.visitor`) | Hebrew | English | Russian |
|---|---|---|---|
| join | להצטרפות | Join | Начать |
| changePlace | שינוי העיר או המנהג | Change the city or custom | Сменить город или обычай |
| title | עיר ומנהג | City and custom | Город и обычай |
| custom | מנהג | Custom | Обычай |
| search | חיפוש עיר | Find a city | Найти город |
| noMatch | אין ברשימה עיר בשם הזה. אפשר לבחור עיר קרובה. | No city by that name. You can pick one nearby. | Такого города в списке нет. Можно выбрать ближайший. |
| privacy | המיקום שלכם נשאר במכשיר הזה. | Your position stays on this device. | Ваше местоположение остаётся на этом устройстве. |
| deniedTelegram | לטלגרם אין גישה למיקום. אפשר לאשר אותה בהגדרות הטלפון, או לבחור עיר מהרשימה. | Telegram can’t see your location. Allow it in your phone’s settings, or pick a city from the list. | У Telegram нет доступа к геопозиции. Разрешите его в настройках телефона или выберите город из списка. |
| pickTitle | באיזו עיר להציג את זמני היום? | Which city’s zmanim? | Зманим какого города показать? |
| pickBody | בחרו עיר כדי לראות את כל היום בעיגול. | Pick a city to see its whole day as a circle. | Выберите город, чтобы увидеть весь его день на круге. |
| pickButton | בחירת עיר | Pick a city | Выбрать город |
| hasAccount | כבר משתמשים ב״זה היום״? | Already use ZeHayom? | Уже пользуетесь ZeHayom? |
| openInTelegram | לפתוח בטלגרם | Open in Telegram | Открыть в Telegram |

Near me's other lines are the public page's (`zmanimSite.near`: button, locating, near, none, denied, unavailable, unsupported).

## 5. Legal texts

The owner approved six lines on 2026-12-26, in all three languages, live with this screen (`LEGAL_UPDATED` 2026-12-27): the Privacy Policy
names the screen beside the zmanim pages (what the request says and how it is counted, the nearest city, what is kept in the browser)
and says what opening the web app in Telegram without an account uses; the Terms name it in who may use it and in how exact the times
are. Everything the screen does is held to them: the position never leaves the device, the choice is kept on the device only, an address
is counted in memory for one minute, and a Telegram id that proves no account reaches no log (`verifyUserAuth`'s 401) and no other
request (the days are asked for with no Referer).

## 6. As built, after the review (2026-12-27)

- **A wide window:** the sheet rises on the page's own sky with no shade (`setShade`), and a card's; a low one (to 620 px) keeps all its
  room, with the brand over the card's own empty top, so there is a circle wherever `CIRCLE_QUERY` says so.
- **A narrow line** draws the place smaller (11 px at least) and then cuts the city, never the custom. In a short phone's circle the
  place, the date under it and the brand over it share the height: about 42, 31 and 32 px.
- **The sky** is by the city's today. When a far day was on the screen as the city was picked, today alone is asked for, once a city.
- **The choice is always built on the latest one:** the device's answer to "Find the nearest city" can come after a custom was picked.
- **The day on the screen stays** when the same city's days are asked for again and do not hold it; it is asked for (`engine.ts` setDays).
- **Telegram without its script:** the launch's signed data is only in the address's hash. The page remembers it (`readInitData`) and a full
  page load carries it on (`launchHash`), so an account is not taken for a visitor.

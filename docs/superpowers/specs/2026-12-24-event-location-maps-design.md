# An event's place opens a map

Approved by the owner on 2026-12-24 ("yes please", to the plan with 1a and 1b).

## What a person gets

- **In an event's details**, the location is a button. A tap opens a small sheet over the details: Waze, Google Maps, Apple Maps
  (on an Apple device only) and Copy address. A choice opens the app and closes the small sheet. Telegram's Back closes the small
  sheet first, then the details.
- **It asks every time.** Telegram cannot say which map apps are installed, and remembering a choice would need a setting to undo it.
- **It shows the place, it does not start driving.** A location is free text ("Grandma's"), so the person sees what was found first.
  Waze documents starting navigation only for coordinates.
- **A location that is a web link** (Zoom, a Maps link) opens that link at once. One that holds a link and other words opens the
  sheet, with the link as its first choice and the maps on the words.
- **Under a Telegram event alert** (start and pickup) whose event has a place, two link buttons: Waze and Google Maps (decision 1a).
  A location with a link in it gets no buttons: Telegram makes the link in the text tappable itself.
- The agenda's row stays as it is: the whole row is one button. The browser notification stays as it is.
- **Privacy Policy** (decision 1b), all three languages, in the list of who gets what: "When you tap an event's location and choose a
  map app, it opens with that location's text."

## How

- `src/lib/map-links.ts` is the only place that builds a map address or reads a location for a link; client-safe, used by the app and
  the bot. `placeOf(location)` gives `{ text, link }`; `mapUrl(app, text)` the address; `mapAppsFor(userAgent)` the sheet's list.
- Addresses: `https://waze.com/ul?q=`, `https://www.google.com/maps/search/?api=1&query=`, `https://maps.apple.com/?q=`. All https, so
  a phone opens the installed app and otherwise the site. No key, no request from our server.
- The text is cut so an address stays well under Google's 2,048 characters (Hebrew takes 6 a letter), and a broken character is
  dropped: encoding one throws, and an exception here would lose the alert.
- An alert that Telegram refuses because of its buttons is sent again without them. Telegram's words quote the button's address, so
  neither the log nor Sentry gets them.
- Never logged: the location, the link, the address built from them.

- Every sheet of the app: a tap within 300 ms of a sheet opening or closing does nothing in a sheet (`BottomSheet`), because a
  double tap on the place would pick the app that came up under the finger, and one on Delete would confirm it.

## Not in this

Coordinates, a saved choice of app, buttons in the agenda row, summaries or WhatsApp.

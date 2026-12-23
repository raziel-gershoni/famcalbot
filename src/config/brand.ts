// The product's name and address (rebrand spec 2026-12-16-rebrand-zehayom): one place for both, read by the site's own
// URL (src/site/config.ts), every built link in production (src/config/urls.ts) and the strings that name the product
// outside the message catalogues (the manifest, the notification fallback title, the User-Agent, the email sender).
// Client-safe: no import. The name in the person's language is the catalogues' common.appName.

/** The product's name, Latin (English and Russian use it as is; Hebrew writes זה היום, messages' common.appName). */
export const BRAND_NAME = 'ZeHayom';

/** The site's and the app's host. */
export const APP_HOST = 'zehayom.app';

/** The site's and the app's origin, with no trailing slash. */
export const APP_ORIGIN = 'https://zehayom.app';

/** The User-Agent of every request to an open-data service (MET, Nominatim, Wikidata, the height bucket): it names the app and where to reach us. */
export const APP_USER_AGENT = `${BRAND_NAME}/1.0 (+${APP_ORIGIN})`;

/** The old host: it redirects here (next.config.js, spec decision 3), and is kept registered for at least a year. */
export const OLD_HOST = 'famcal.bot';

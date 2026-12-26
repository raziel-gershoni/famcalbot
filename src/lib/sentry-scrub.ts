/**
 * Credentials out of Sentry. Telegram initData (the X-Telegram-Init-Data header, or a body
 * field, 24h) and the __Host-famcal_session cookie (up to 30 days) stay valid, and the SDK copies
 * every request header, the cookies, the URL with its query and the body into server
 * events. Root spans carry each header as an `http.request.header.<name>` attribute, and
 * the SDK's name filter misses x-telegram-init-data. In the browser, request.url and the
 * navigation breadcrumbs carry the launch fragment (#tgWebAppData=<initData>).
 *
 * Shared secrets too: the cron Authorization header, Telegram's webhook secret header, the
 * secret / sig / hub.verify_token query values, and the bot token a Telegram Bot API URL
 * carries in its path (/bot<id>:<token>/), also in server breadcrumbs, span descriptions and the
 * transaction name.
 *
 * And sign-in's one-time values and the email address (web sign-in spec §8): code, state,
 * token, id_token and email leave URLs, queries and JSON or form bodies. That also covers the
 * Google Calendar connect's code and state, its Finish here id (token) and the WhatsApp magic
 * link's token. A body's name goes too (Create account sends the name typed on /signup, web
 * sign-up spec §8): no Sentry field holds a person's name. A partner invite's token leaves them
 * too (web sign-up spec §3.7): the `invite` name, and the invite page's own path,
 * /invite/<64 hex>, wherever a URL or a name holds it.
 *
 * Browser notifications (spec 2026-11-05-web-push §3.4): a device's endpoint is a credential (its path is the push
 * service's token for that browser), and its keys too. The endpoint, keys, p256dh and auth names leave bodies, and the
 * push services' URL paths (FCM's, Apple's, Mozilla's, WNS's) leave every URL, breadcrumb, name and description
 * (web-push/config.ts PUSH_SERVICE_HOSTS are the hosts a device may use; smoke-sentry-scrub #15 holds the two together).
 *
 * The place a request for zmanim names (the Jewish times API, spec 2026-11-07-zmanim-api §3.6; a visitor's zmanim screen; the
 * city pages), and its custom: the lat, lon, city and community query values leave URLs and queries.
 *
 * The account a request names, `user_id`: in the Mini App it is the person's Telegram id. Its value leaves URLs, queries, the
 * Referer and breadcrumbs, on the server and in the browser; a report names the person by an extra, tag or Sentry's user
 * that holds the account's own id (verifyUserAuth sets it, src/lib/api-auth.ts).
 *
 * A Google calendar's id, which for a person's calendar is their email address: it leaves the Calendar API's URL paths
 * in every URL, breadcrumb, name and description (GOOGLE_CALENDAR_ID_PATH).
 *
 * A WhatsApp message id, a wamid (`wamid.` and a base64 protobuf whose first field is the recipient's phone number), leaves
 * every string; Meta's wa_id and recipient_id, and a message's `from` when it is a number, leave a webhook body of any depth
 * (scrubWhatsAppIds). Our own logs show such an id only through waMessageForLog (src/lib/log-safe.ts).
 *
 * No imports: the server, edge and client Sentry configs all load this module. The types
 * are structural so Sentry's own event types fit them.
 */

type Dict = Record<string, unknown>;

interface ScrubbableRequest {
  url?: string;
  query_string?: unknown;
  data?: unknown;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
}

interface ScrubbableBreadcrumb {
  category?: string;
  message?: string;
  data?: Dict;
}

interface ScrubbableEvent {
  request?: ScrubbableRequest;
  /** An error's type and message: a Google request that got no answer names its URL, a calendar id in its path */
  exception?: { values?: { value?: string; stacktrace?: { frames?: { filename?: string }[] } }[] };
  message?: string;
  logentry?: { message?: string };
  /** A transaction event's name: a root span for an outgoing call is named by its URL */
  transaction?: string;
  contexts?: Record<string, Dict | undefined>;
  spans?: { description?: string; data?: Dict }[];
  breadcrumbs?: ScrubbableBreadcrumb[];
}

const SCRUBBED = '[scrubbed]';
const INIT_DATA_PARAM = /initData=[^&#]*/gi;
/**
 * Query names whose value is a secret: the cron secret, image-link signatures, Meta's verify token, an OAuth code and
 * state, a one-time link's token, an id_token, an email address, a partner invite's token, and the Calendar API's move
 * destination (a calendar id: a person's is their address).
 */
const SECRET_PARAM_NAMES = ['secret', 'sig', 'hub.verify_token', 'code', 'state', 'token', 'id_token', 'email', 'invite', 'destination'];
const SECRET_PARAM = /(^|[?&])(secret|sig|hub\.verify_token|code|state|token|id_token|email|invite|destination)=[^&#]*/gi;
/**
 * The Jewish times API's place (spec 2026-11-07-zmanim-api §3.6): /api/v1/*?city=…&lat=…&lon=… names a place, and no
 * Sentry field holds one. A visitor's zmanim screen (/api/zmanim/city) and the city pages name a city the same way, and a custom
 * (community), which can show a person's religious practice. Its own rule beside the secret query values: URLs and queries, as SECRET_PARAM.
 */
const PLACE_PARAM_NAMES = ['lat', 'lon', 'city', 'community'];
const PLACE_PARAM = /(^|[?&])(lat|lon|city|community)=[^&#]*/gi;
/**
 * The account a request names: every Mini App call and page carries `?user_id=<Telegram id>` (verifyUserAuth), and no Sentry
 * field holds a person's Telegram id. A browser session's is the account's own id, scrubbed with it: the URL can't tell.
 */
const PERSON_PARAM_NAMES = ['user_id'];
const PERSON_PARAM = /(^|[?&])(user_id)=[^&#\s"')]*/gi;
/**
 * Body fields dropped from a request body, any case: initData, sign-in's code, state, token, id_token, email and invite,
 * a name, and a browser's push subscription (endpoint, keys, p256dh, auth).
 */
const SECRET_BODY_FIELDS = new Set(['initdata', 'code', 'state', 'token', 'id_token', 'email', 'name', 'invite', 'endpoint', 'keys', 'p256dh', 'auth']);
/** The same fields as JSON members (a string, or a bare number or word), for JSON the SDK cut off at its size limit. */
const SECRET_JSON_MEMBER = /"(initData|code|state|token|id_token|email|name|invite|endpoint|keys|p256dh|auth)"\s*:\s*(?:"(?:[^"\\]|\\.)*"?|[^,}\]\s]*)/gi;
/** And as fields of a form body. */
const SECRET_FORM_FIELD = /(^|&)(initData|code|state|token|id_token|email|name|invite|endpoint|keys|p256dh|auth)=[^&]*/gi;
/** A Telegram Bot API path, /bot<id>:<token> ('%3A' when the colon is encoded). */
const BOT_TOKEN_PATH = /\/bot\d+(?::|%3A)[A-Za-z0-9_-]+/gi;
/**
 * Connect Telegram's one-time token, w_<22 base64url characters> (src/services/telegram-connect.ts): in the /start text
 * of the Telegram webhook's body, and in any breadcrumb or URL that quotes it.
 */
const CONNECT_TOKEN = /\bw_[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/g;
/**
 * The Google connect's pending id, gc_<32 base64url characters> (src/services/google-connect.ts): it rides in the same
 * /start text, and in a WhatsApp message, so it is scrubbed the same way.
 */
const GOOGLE_CONNECT_ID = /\bgc_[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])/g;
/**
 * Send a copy's offer token (src/services/event-copy/offers.ts): cp_<22 base64url characters> in the /start text and the
 * command breadcrumb, cp:<token>:<calendar> in a button's callback data.
 */
const COPY_TOKEN = /\b(cp[_:])[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/g;
/** The partner invite's packed token in a /start parameter, invite_<43 base64url characters> (src/lib/invite-link.ts). */
const INVITE_START = /\b(invite_)[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;
/**
 * A WhatsApp message id, `wamid.<base64 of a protobuf>`, whose first field is the recipient's phone number: a send's
 * answer, a status's id and an inbound message's id. Cut off or not, it holds the number.
 */
const WAMID = /\bwamid\.[A-Za-z0-9+/=_-]{10,}/g;
/**
 * Meta's wa_id and recipient_id as members of a webhook body: JSON ("wa_id":"…", a value cut off at the SDK's size limit
 * too) or as util.inspect prints an object (wa_id: '…'), so one in a console line or an error's text goes too.
 */
const WHATSAPP_NUMBER_MEMBER = /(\b(?:wa_id|recipient_id)["']?\s*:\s*)(["'])(?:(?!\2)[^\\]|\\.)*\2?/g;
/** An inbound message's `from`, when it is a phone number (a Telegram `from` is an object, and no other `from` is digits), in either form. */
const WHATSAPP_FROM_MEMBER = /(\bfrom["']?\s*:\s*)(["'])\+?\d{6,}\2?/g;
/** The WhatsApp ids out of a text: a wamid anywhere, and the number members of a webhook body, as JSON or as util.inspect prints it. */
export function scrubWhatsAppIds(text: string): string {
  return text
    .replace(WAMID, `wamid.${SCRUBBED}`)
    .replace(WHATSAPP_NUMBER_MEMBER, `$1$2${SCRUBBED}$2`)
    .replace(WHATSAPP_FROM_MEMBER, `$1$2${SCRUBBED}$2`);
}
/**
 * Upstash's errors quote the command they refused, key and value ("…, command was: [["get","wa:onboard:<number>"]]"), and
 * a key can hold a phone number or a Telegram id. The rest of the line goes, but for the command's name.
 */
const REDIS_COMMAND = /(\bcommand was: (?:\[*"[a-z]+")?).*/gi;
export function scrubRedisCommands(text: string): string {
  return text.replace(REDIS_COMMAND, `$1${SCRUBBED}`);
}
/** The ids and tokens out of a string. gc_ first: a w_ pattern could match inside a gc_ id that holds "-w_" and leave the rest. */
function scrubConnectIds(text: string): string {
  return scrubWhatsAppIds(
    scrubRedisCommands(text)
      .replace(GOOGLE_CONNECT_ID, `gc_${SCRUBBED}`)
      .replace(COPY_TOKEN, `$1${SCRUBBED}`)
      .replace(INVITE_START, `$1${SCRUBBED}`)
      .replace(CONNECT_TOKEN, `w_${SCRUBBED}`),
  );
}
/** The partner invite page's path, /invite/<the token's 64 hex characters> (src/lib/invite-token.ts), in a URL or a name. */
const INVITE_PATH = /\/invite\/[0-9a-f]{64}(?![0-9a-f])/gi;
/**
 * A push service's URL path, the token of one browser's subscription: FCM (fcm.googleapis.com/fcm/send/<token>), Apple
 * (*.push.apple.com/<token>), Mozilla (*.push.services.mozilla.com/wpush/v2/<token>) and WNS (*.notify.windows.com/w/,
 * its token in the query, which SECRET_PARAM scrubs). The host stays, for debugging. A path already scrubbed is left as
 * it is, so a second scrub changes nothing.
 */
const PUSH_SERVICE_PATH = /(https?:\/\/(?:[a-z0-9-]+\.)*(?:fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)(?::\d+)?)\/(?!\[scrubbed\])[^\s?#"']+/gi;
/**
 * A Google Calendar API path's calendar id (googleapis.com/calendar/v3/calendars/<id>/events/..., users/me/calendarList/<id>):
 * a person's calendar is named by their email address (the primary one, and a calendar someone shares), and every outgoing
 * call's breadcrumb, span and transaction name carries the URL. The id goes; the host and the rest of the path stay. A
 * path already scrubbed is left as it is.
 */
const GOOGLE_CALENDAR_ID_PATH = /(googleapis\.com\/calendar\/v3\/(?:calendars|users\/me\/calendarList))\/(?!\[scrubbed\])[^/?#\s"']+/gi;
/**
 * The height lookups abroad (spec 2026-12-20-heights-abroad §9): the height map's URL path names its 1° tile, and
 * Wikidata's query names the town (entity=Q…). The host stays; a path already scrubbed is left as it is.
 */
const HEIGHT_MAP_PATH = /(https?:\/\/copernicus-dem-90m\.s3\.amazonaws\.com(?::\d+)?)\/(?!\[scrubbed\])[^\s?#"']+/gi;
const WIKIDATA_ENTITY = /([?&])entity=Q\d+/gi;
/** Request headers that carry a credential, or (Next's router state) the page's query as encoded JSON, its user_id included. Lower-cased. */
const SECRET_HEADERS = new Set(['x-telegram-init-data', 'cookie', 'authorization', 'x-telegram-bot-api-secret-token', 'next-router-state-tree']);
/**
 * The messaging webhook, on either host. Meta calls it with the User-Agent "facebookexternalua", which Sentry's inbound
 * web-crawlers filter takes for Facebook's crawler and drops: until 2026-12-23 no report made while handling a WhatsApp
 * webhook (every refused send among them) was ever kept. Such an event leaves without that header; every other request
 * keeps its own, so an error a real crawler causes on a page is still filtered. smoke-sentry-envelopes.ts #4 pins it.
 */
const WEBHOOK_URL = /^https?:\/\/[^/?#]+\/api\/webhook(?:[/?#]|$)/i;
/** The same headers as span attribute names: http.request.header.<name>, '-' as '_'. */
const SECRET_HEADER_ATTRIBUTE = /^http\.request\.header\.(x_telegram_init_data|cookie|authorization|x_telegram_bot_api_secret_token|next_router_state_tree)(\..*)?$/;

/** initData, the secret query values, a place's and the account's (user_id), a bot token, a push service's path, a Google calendar id, the height map's tile and a Wikidata town scrubbed from a URL, a path or a description. */
function scrubSecrets(text: string): string {
  return scrubWhatsAppIds(scrubRedisCommands(text)
    .replace(INIT_DATA_PARAM, `initData=${SCRUBBED}`)
    .replace(SECRET_PARAM, `$1$2=${SCRUBBED}`)
    .replace(PLACE_PARAM, `$1$2=${SCRUBBED}`)
    .replace(PERSON_PARAM, `$1$2=${SCRUBBED}`)
    .replace(BOT_TOKEN_PATH, `/bot${SCRUBBED}`)
    .replace(GOOGLE_CONNECT_ID, `gc_${SCRUBBED}`)
    .replace(COPY_TOKEN, `$1${SCRUBBED}`)
    .replace(INVITE_START, `$1${SCRUBBED}`)
    .replace(CONNECT_TOKEN, `w_${SCRUBBED}`)
    .replace(INVITE_PATH, `/invite/${SCRUBBED}`)
    .replace(PUSH_SERVICE_PATH, `$1/${SCRUBBED}`)
    .replace(GOOGLE_CALENDAR_ID_PATH, `$1/${SCRUBBED}`)
    .replace(HEIGHT_MAP_PATH, `$1/${SCRUBBED}`)
    .replace(WIKIDATA_ENTITY, `$1entity=${SCRUBBED}`));
}

/**
 * A Google calendar's id out of any text: the Calendar API's paths and a move's destination. The console scrub
 * (src/lib/console-scrub.ts) runs it on every line: a Google request that got no answer names its URL in its message.
 */
export function scrubGoogleCalendarIds(text: string): string {
  return text
    .replace(GOOGLE_CALENDAR_ID_PATH, `$1/${SCRUBBED}`)
    .replace(/([?&])destination=[^&#\s"')]*/gi, `$1destination=${SCRUBBED}`);
}

/** A URL or path with initData, the secret query values and a bot token scrubbed, and no #fragment. */
export function scrubUrl(url: string): string {
  const hash = url.indexOf('#');
  return scrubSecrets(hash === -1 ? url : url.slice(0, hash));
}

const isSecretParam = (name: unknown) =>
  name === 'initData' || (typeof name === 'string' && [SECRET_PARAM_NAMES, PLACE_PARAM_NAMES, PERSON_PARAM_NAMES].some(names => names.includes(name.toLowerCase())));

function scrubQuery(query: unknown): unknown {
  if (typeof query === 'string') return scrubSecrets(query);
  if (Array.isArray(query)) {
    return query.map((pair) => (Array.isArray(pair) && isSecretParam(pair[0]) ? [pair[0], SCRUBBED] : pair));
  }
  if (query && typeof query === 'object') {
    const secretKeys = Object.keys(query).filter(isSecretParam);
    if (secretKeys.length === 0) return query;
    const scrubbed: Dict = { ...(query as Dict) };
    for (const key of secretKeys) scrubbed[key] = SCRUBBED;
    return scrubbed;
  }
  return query;
}

const isSecretField = (name: string) => SECRET_BODY_FIELDS.has(name.toLowerCase());
const hasSecretField = (body: object) => Object.keys(body).some(isSecretField);

function withoutSecretFields(body: Dict): Dict {
  return Object.fromEntries(Object.entries(body).filter(([name]) => !isSecretField(name)));
}

function scrubBody(data: unknown): unknown {
  if (typeof data === 'string') {
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (!hasSecretField(parsed)) return data;
        return JSON.stringify(withoutSecretFields(parsed as Dict));
      }
    } catch {
      // A form body, or JSON the SDK cut off at its size limit
    }
    return data
      .replace(SECRET_JSON_MEMBER, `"$1":"${SCRUBBED}"`)
      .replace(SECRET_FORM_FIELD, `$1$2=${SCRUBBED}`)
      .replace(INIT_DATA_PARAM, `initData=${SCRUBBED}`);
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && hasSecretField(data)) {
    return withoutSecretFields(data as Dict);
  }
  return data;
}

/**
 * A Telegram Guest Mode update (`guest_message`) carries a message from another chat, often written by someone who never
 * used FamCal (the one the person replied to when they mentioned the bot), so the whole message leaves the body and only
 * the update's id stays. A body that is a string is matched as text, so JSON the SDK cut off is caught too.
 */
const GUEST_MESSAGE_MEMBER = /"guest_message"\s*:/;
function scrubGuestBody(data: unknown): unknown {
  if (typeof data === 'string') {
    if (!GUEST_MESSAGE_MEMBER.test(data)) return data;
    const id = data.match(/"update_id"\s*:\s*(\d+)/)?.[1];
    return JSON.stringify(id ? { update_id: Number(id), guest_message: SCRUBBED } : { guest_message: SCRUBBED });
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && 'guest_message' in data) {
    const updateId = (data as Dict).update_id;
    return updateId === undefined ? { guest_message: SCRUBBED } : { update_id: updateId, guest_message: SCRUBBED };
  }
  return data;
}

/**
 * Connect Telegram's token and the Google connect's pending id out of a request body of any shape: the Telegram
 * webhook's update carries them deep inside (message.text), where the field rules above don't look. A body that can't
 * be written out as JSON is left as it is.
 */
function scrubConnectBody(data: unknown): unknown {
  if (typeof data === 'string') return scrubConnectIds(data);
  if (!data || typeof data !== 'object') return data;
  try {
    const text = JSON.stringify(data);
    const scrubbed = scrubConnectIds(text);
    return scrubbed === text ? data : JSON.parse(scrubbed);
  } catch {
    console.warn('[sentry-scrub] a request body could not be read for a Connect Telegram token');
    return data;
  }
}

/** Every header left, the Referer above all, without a secret or user_id in a URL it holds. */
function scrubHeaderUrls(headers: Record<string, string>) {
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string') headers[name] = scrubSecrets(value);
  }
}

/** Drops the credential header attributes; scrubs initData, secret query values and a bot token from any string. */
function scrubSpanData(data: Dict | undefined) {
  if (!data) return;
  for (const key of Object.keys(data)) {
    if (SECRET_HEADER_ATTRIBUTE.test(key.toLowerCase().replace(/-/g, '_'))) {
      delete data[key];
    } else if (typeof data[key] === 'string') {
      data[key] = scrubSecrets(data[key] as string);
    }
  }
}

/** Server and edge `beforeSend`: no initData, session cookie or sign-in secret in the event's request, and no User-Agent on the messaging webhook's (WEBHOOK_URL). */
export function scrubServerEvent<E extends ScrubbableEvent>(event: E): E {
  const request = event.request;
  if (request) {
    if (request.headers) {
      const isWebhook = typeof request.url === 'string' && WEBHOOK_URL.test(request.url);
      for (const name of Object.keys(request.headers)) {
        if (SECRET_HEADERS.has(name.toLowerCase()) || (isWebhook && name.toLowerCase() === 'user-agent')) delete request.headers[name];
      }
      scrubHeaderUrls(request.headers);
    }
    delete request.cookies;
    if (typeof request.url === 'string') request.url = scrubUrl(request.url);
    if (request.query_string !== undefined) request.query_string = scrubQuery(request.query_string);
    if (request.data !== undefined) request.data = scrubConnectBody(scrubBody(scrubGuestBody(request.data)));
  }
  // onRequestError records the request path, query included
  const nextjs = event.contexts?.nextjs;
  if (nextjs && typeof nextjs.request_path === 'string') nextjs.request_path = scrubUrl(nextjs.request_path);
  // An error's message and a captured message: a failed request's message names its URL
  for (const exception of event.exception?.values ?? []) {
    if (typeof exception.value === 'string') exception.value = scrubSecrets(exception.value);
  }
  if (typeof event.message === 'string') event.message = scrubSecrets(event.message);
  if (typeof event.logentry?.message === 'string') event.logentry.message = scrubSecrets(event.logentry.message);
  return event;
}

/** Server and edge `beforeSendTransaction`: the span header attributes and descriptions, the transaction name, and the request. */
export function scrubServerTransaction<E extends ScrubbableEvent>(event: E): E {
  scrubServerEvent(event);
  scrubSpanData(event.contexts?.trace?.data as Dict | undefined);
  // A root span for an outgoing call is named by its URL, and that name becomes the transaction's
  if (typeof event.transaction === 'string') event.transaction = scrubSecrets(event.transaction);
  const trace = event.contexts?.trace;
  if (trace && typeof trace.description === 'string') trace.description = scrubSecrets(trace.description);
  for (const span of event.spans ?? []) {
    scrubSpanData(span.data);
    if (typeof span.description === 'string') span.description = scrubSecrets(span.description);
  }
  return event;
}

/** Outgoing requests whose query names the person's place: MET's forecast (lat, lon), Nominatim (q) and Wikidata (the town's entity). */
const PLACE_QUERY_HOSTS = new Set(['api.met.no', 'nominatim.openstreetmap.org', 'www.wikidata.org']);

/** The host of a breadcrumb's url, or '' when it is not a URL. */
function breadcrumbHost(url: unknown): string {
  if (typeof url !== 'string') return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * Server `beforeBreadcrumb`: outgoing http and fetch breadcrumbs carry the full URL, and a
 * Telegram Bot API call has the bot token in its path. Scrubs the message and every string
 * in the data. A request to a place lookup or the forecast loses its query (`http.query`, and
 * any query left on the url): it holds the person's place, by name or by coordinates.
 */
export function scrubServerBreadcrumb<B extends ScrubbableBreadcrumb>(breadcrumb: B): B {
  if (typeof breadcrumb.message === 'string') breadcrumb.message = scrubSecrets(breadcrumb.message);
  const data = breadcrumb.data;
  if (data) {
    for (const key of Object.keys(data)) {
      const value = data[key];
      if (typeof value === 'string') data[key] = scrubSecrets(value);
      // A console breadcrumb keeps the call's arguments as an array
      else if (Array.isArray(value)) data[key] = value.map((item) => (typeof item === 'string' ? scrubSecrets(item) : item));
    }
    if (PLACE_QUERY_HOSTS.has(breadcrumbHost(data.url))) {
      delete data['http.query'];
      data.url = (data.url as string).split(/[?#]/)[0];
    }
  }
  return breadcrumb;
}

/**
 * A click's or a key's breadcrumb is the selector of the element, with the words of its attributes: an event's title in a row's
 * aria-label, a visitor's city and custom in the zmanim screen's. The words go; the tag, the classes and the type say which button it was.
 */
const WORDS_OF_ELEMENT = /\[(aria-label|title|alt|name)="[\s\S]*?"\](?=\[| > |$)/g;

/** Client `beforeBreadcrumb`: navigation, fetch and xhr URLs without their #fragment, and a click's element without its words. */
export function scrubBreadcrumb<B extends ScrubbableBreadcrumb>(breadcrumb: B): B {
  if (breadcrumb.category?.startsWith('ui.') && breadcrumb.message) breadcrumb.message = breadcrumb.message.replace(WORDS_OF_ELEMENT, `[$1="${SCRUBBED}"]`);
  const data = breadcrumb.data;
  if (!data) return breadcrumb;
  const keys = breadcrumb.category === 'navigation' ? ['from', 'to']
    : breadcrumb.category === 'fetch' || breadcrumb.category === 'xhr' ? ['url']
    : [];
  for (const key of keys) {
    if (typeof data[key] === 'string') data[key] = scrubUrl(data[key] as string);
  }
  return breadcrumb;
}

/** Client `beforeSend` and `beforeSendTransaction`: request.url, the Referer, an inline script's frames (named by the page's URL) and the breadcrumbs. */
export function scrubBrowserEvent<E extends ScrubbableEvent>(event: E): E {
  if (typeof event.request?.url === 'string') event.request.url = scrubUrl(event.request.url);
  if (event.request?.headers) scrubHeaderUrls(event.request.headers);
  for (const exception of event.exception?.values ?? []) {
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (typeof frame.filename === 'string') frame.filename = scrubUrl(frame.filename);
    }
  }
  event.breadcrumbs?.forEach(scrubBreadcrumb);
  return event;
}

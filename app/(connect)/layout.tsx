import type { ReactNode } from 'react';
import '@fontsource/rubik/400.css';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/600.css';
import '@fontsource/rubik/700.css';
import '../globals.css';

/**
 * The root layout of the three Google connect pages: /refresh-token, /oauth-callback and /oauth-complete
 * (plan W4-3). The route group changes no URL: the proxy still skips the three paths (proxy.ts) and robots.ts
 * still keeps them out of search.
 *
 * It loads the app's global CSS, whose tokens (--bg-white, --text-primary, --brand-primary-dark) are the kit's ground,
 * text and accent, and the app's typeface, Rubik (its weights from the app's own build, as the (app) layout loads them).
 * The document itself (<html lang dir>,
 * the provider, the Telegram SDK on /refresh-token only) is ConnectShell's, which each page renders: the
 * language is the page's to know (the user's, the browser's or ?locale), and a layout sees no search params.
 */
export default function ConnectLayout({ children }: { children: ReactNode }) {
  return children;
}

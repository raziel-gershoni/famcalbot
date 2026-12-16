/**
 * URL Configuration
 * Centralized URL helper to avoid hardcoded domain strings
 */

import { APP_ORIGIN } from './brand';

/**
 * The base URL every link, OAuth redirect and menu button is built on.
 * - In production: always the brand origin (https://zehayom.app, src/config/brand.ts). NEXT_PUBLIC_APP_URL is not read
 *   there, so a Railway variable left at an old address can't send anyone to it (rebrand spec 2026-12-16).
 * - Elsewhere (local development, the smokes): NEXT_PUBLIC_APP_URL, else http://localhost:3000.
 */
export function getBaseUrl(): string {
  if (process.env.NODE_ENV === 'production') return APP_ORIGIN;
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL;
  }
  return 'http://localhost:3000';
}

/**
 * Build a full URL path
 * @param path - The path to append (with or without leading slash)
 * @returns Full URL with base
 */
export function buildUrl(path: string): string {
  const base = getBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

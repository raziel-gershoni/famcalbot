'use client';

// TEMPORARY (2026-12-21): runs the launch-insets probe (src/lib/telegram-insets-probe.ts) once per page load. Remove it
// with the probe once the chat-list header bug is fixed. Draws nothing.

import { useEffect } from 'react';
import { probeTelegramInsets } from '@/src/lib/telegram-insets-probe';

export function TelegramInsetsProbe() {
  useEffect(() => {
    probeTelegramInsets();
  }, []);
  return null;
}

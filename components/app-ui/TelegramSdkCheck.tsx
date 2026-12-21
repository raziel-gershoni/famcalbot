'use client';

// Reports a Telegram SDK that did not load (reportMissingTelegramSdk, src/lib/telegram-sdk.ts) once on every Mini App
// page, so no failed load goes unreported. It loads nothing: only the pages that draw after the SDK's one more try
// (PageGate, TelegramDashboardRedirect) ask for it, because an SDK that comes under a page already drawn without it
// would take that page's in-page Back away and give it no Telegram Back button. Draws nothing.

import { useEffect } from 'react';
import { reportMissingTelegramSdk } from '@/src/lib/telegram-sdk';

export function TelegramSdkCheck() {
  useEffect(() => {
    reportMissingTelegramSdk();
  }, []);
  return null;
}

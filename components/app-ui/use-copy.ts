'use client';

// Copying a text with a tap (CopyField's link, the place sheet's address): `copied` is true for 2 seconds after it worked.
// Where the clipboard is not there to use (an old WebView, a refusal) it is never true: the reason is logged, without the
// text, and `onBlocked` offers the person another way. It never throws.

import { useEffect, useRef, useState } from 'react';

/** How long a copy is said to have worked. */
const COPIED_MS = 2000;

export function useCopy(value: string, onBlocked: () => void): { copied: boolean; copy: () => Promise<void> } {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('navigator.clipboard is not available');
      await navigator.clipboard.writeText(value);
    } catch (error) {
      console.warn('[copy] clipboard unavailable:', error);
      onBlocked();
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  return { copied, copy };
}

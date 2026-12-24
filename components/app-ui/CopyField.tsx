'use client';

// The copy-link field (W3; plan docs/superpowers/plans/2026-10-27-app-ui-W3-partner-invite.md): a read-only text field
// with the link, always left to right (a URL in a Hebrew page), and a 44 px button that copies it. Its CSS is
// FORM_CSS's (.ch-copy-field*), which the screen renders; it sits on a FormCard.
//
// - A tap writes the value to the clipboard, then says "Copied" for 2 seconds: the button's name, the check mark and a
//   status a screen reader announces (the label comes in already translated).
// - `disabled` is for a moment when the link is about to change (a request is replacing it): the button is disabled and
//   copies nothing. A screen that replaces the link gives the field a `key` of the link, so a new link starts without "Copied".
// - Where the clipboard is not there to use (an old WebView, a refusal) it never says Copied: it logs why and selects the
//   field's text, so a long press copies it. It never throws (use-copy.ts).
//
// Client-safe: no import beyond React, the icons and use-copy.ts; the labels come in already translated.

import { useRef } from 'react';
import { Check, Copy } from 'lucide-react';
import { useCopy } from './use-copy';

export interface CopyFieldProps {
  /** The field's accessible name. */
  label: string;
  value: string;
  /** The button's name. */
  copyLabel: string;
  /** The button's name, and the status, for the moment after a copy. */
  copiedLabel: string;
  /** The button is disabled: nothing is copied. */
  disabled?: boolean;
}

export function CopyField({ label, value, copyLabel, copiedLabel, disabled }: CopyFieldProps) {
  const input = useRef<HTMLInputElement>(null);

  const selectText = () => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.select();
    // iOS ignores select() on its own
    el.setSelectionRange(0, el.value.length);
  };

  const { copied, copy } = useCopy(value, selectText);

  return (
    <div className="ch-copy-field">
      <input ref={input} className="ch-copy-field-input" readOnly dir="ltr" aria-label={label} value={value} />
      <button type="button" className="ch-icon-btn ch-copy-field-btn" aria-label={copied ? copiedLabel : copyLabel} disabled={disabled} onClick={copy}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </button>
      <span className="ch-visually-hidden" role="status">
        {copied ? copiedLabel : ''}
      </span>
    </div>
  );
}

'use client';

// What an admin can do to the account itself (plan docs/superpowers/plans/2026-10-27-app-ui-A-admin-panel.md, Design > User profile 7),
// last on the page, and nothing that takes something away without asking:
// - Suspend (optional reason, asks first), or Unsuspend (it works at once and says so);
// - Block everything they sign in with, so they cannot sign up again (web sign-up spec 2026-11-03 §2.8), which suspends them too: a
//   sheet that names the Telegram id and WhatsApp number they have (the body says their Google account and email go too; the server
//   reads all of them by the database id), a reason, a confirm. It shows for every account but the viewer's own, a browser-only one
//   included, until they are blocked and suspended;
// - for a blocked person, since when and why, and Unblock in place of Suspend and Unsuspend (the server suspends them for as long as
//   they are blocked): everything of theirs at once, no question, like Unsuspend (spec 2026-12-24 block-suspends §2.2);
// - Delete for good: a sheet in which the person types DELETE, which is what the server requires (so it is Latin in every language).
//   While it works nothing closes the sheet. When it is done the profile is gone and the panel goes back to the people list, which says
//   whose account was deleted.
// The viewer's own account offers none of these (the routes refuse them), and says so.

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FormCard, FormRow, TextField } from '@/components/app-ui/form-kit';
import { Notice } from '@/components/app-ui/Notice';
import { SectionLabel } from '@/components/app-ui/ScreenHeader';
import { isBusy } from '../../data/admin-api';
import { dateTime24 } from '../../data/format';
import { ActionSheet, failureText, type Message, type SectionProps } from './shared';

/** The word the route requires before it deletes a person. */
const CONFIRMATION = 'DELETE';
/** A Latin id or number inside a Hebrew line keeps its own order. */
const isolate = (text: string) => `⁦${text}⁩`;

export function Account({ person, profile, isSelf, onDeleted }: SectionProps & { onDeleted: (name: string) => void }) {
  const t = useTranslations('admin');
  const locale = useLocale();
  const [sheet, setSheet] = useState<'suspend' | 'block' | 'delete' | null>(null);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [message, setMessage] = useState<Message | null>(null);

  const open = (which: 'suspend' | 'block' | 'delete') => {
    setMessage(null);
    setReason('');
    setTyped('');
    setSheet(which);
  };
  const close = () => setSheet(null);
  const done = (text: string) => {
    setSheet(null);
    setMessage({ tone: 'info', text });
  };

  // What holds the account now, and the action that lifts it. A block comes first: Unsuspend is refused while it stands
  const held = person.blocked
    ? {
        line: t('profile.account.blockedOn', { date: dateTime24(person.blocked.at, locale) }),
        reason: person.blocked.reason,
        action: 'unban' as const,
        label: t('profile.account.unblock'),
        done: t('profile.account.unblocked', { name: person.name }),
      }
    : person.suspendedAt
      ? {
          line: t('profile.account.suspendedOn', { date: dateTime24(person.suspendedAt, locale) }),
          reason: person.suspendedReason,
          action: 'unsuspend' as const,
          label: t('profile.account.unsuspend'),
          done: t('profile.account.unsuspended', { name: person.name }),
        }
      : null;

  const lift = async ({ action, done: text }: { action: 'unban' | 'unsuspend'; done: string }) => {
    setMessage(null);
    const outcome = await profile[action]();
    if (outcome.ok) setMessage({ tone: 'info', text });
    else if (!isBusy(outcome)) setMessage({ tone: 'error', text: failureText(t as unknown as (key: string) => string, action, outcome) });
  };

  return (
    <>
      <SectionLabel>{t('profile.account.title')}</SectionLabel>
      {isSelf ? (
        <Notice>{t('profile.self')}</Notice>
      ) : (
        <FormCard>
          {held ? (
            <>
              <div className="ch-form-row">
                <span className="ch-form-label">
                  <span>{held.line}</span>
                  {held.reason ? (
                    <span className="ch-form-hint" dir="auto">
                      {t('profile.account.suspendedReason', { reason: held.reason })}
                    </span>
                  ) : null}
                </span>
              </div>
              <button type="button" className="ch-form-row ch-action-row" disabled={profile.working !== null} aria-busy={profile.working === held.action || undefined} onClick={() => void lift(held)}>
                <span className="ch-form-label">{held.label}</span>
                {profile.working === held.action ? <span className="ch-form-spinner" aria-hidden="true" /> : null}
              </button>
            </>
          ) : (
            <button type="button" className="ch-form-row ch-action-row" aria-haspopup="dialog" onClick={() => open('suspend')}>
              <span className="ch-form-label">{t('profile.account.suspend')}</span>
            </button>
          )}
          {/* Blocked but not suspended (blocked before a block suspended): pressing Block again suspends them */}
          {person.blocked && person.suspendedAt ? null : (
            <button type="button" className="ch-form-row ch-action-row" aria-haspopup="dialog" onClick={() => open('block')}>
              <span className="ch-form-label">{t('profile.account.block')}</span>
            </button>
          )}
          <button type="button" className="ch-form-row ch-danger-row" aria-haspopup="dialog" onClick={() => open('delete')}>
            {t('profile.account.delete')}
          </button>
        </FormCard>
      )}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      {sheet === 'suspend' ? (
        <ActionSheet
          action="suspend"
          title={t('profile.account.suspendTitle', { name: person.name })}
          body={t('profile.account.suspendBody')}
          confirmLabel={t('profile.account.suspendConfirm')}
          tone="danger"
          run={() => profile.suspend(reason)}
          onDone={() => done(t('profile.account.suspended', { name: person.name }))}
          onClose={close}
        >
          <FormCard>
            <TextField label={t('profile.account.reason')} placeholder={t('profile.account.reason')} value={reason} onChange={setReason} />
          </FormCard>
        </ActionSheet>
      ) : null}
      {sheet === 'block' ? (
        <ActionSheet
          action="ban"
          title={t('profile.account.blockTitle', { name: person.name })}
          body={t('profile.account.blockBody')}
          confirmLabel={t('profile.account.blockConfirm')}
          tone="danger"
          run={() => profile.ban(reason)}
          onDone={() => done(t('profile.account.blockedDone'))}
          onClose={close}
        >
          <FormCard>
            {person.telegramId !== null ? <FormRow label={t('profile.account.blockTelegram')} hint={isolate(String(person.telegramId))} /> : null}
            {person.whatsappPhone ? <FormRow label={t('profile.account.blockWhatsapp')} hint={isolate(person.whatsappPhone)} /> : null}
            <TextField label={t('profile.account.reason')} placeholder={t('profile.account.reason')} value={reason} onChange={setReason} />
          </FormCard>
        </ActionSheet>
      ) : null}
      {sheet === 'delete' ? (
        <ActionSheet
          action="hardDelete"
          title={t('profile.account.deleteTitle', { name: person.name })}
          body={t('profile.account.deleteBody')}
          confirmLabel={t('profile.account.deleteConfirm')}
          tone="danger"
          confirmDisabled={typed !== CONFIRMATION}
          run={() => profile.hardDelete(typed)}
          onDone={() => onDeleted(person.name)}
          onClose={close}
        >
          <p className="ch-form-fixed">{t('profile.account.deleteType')}</p>
          <FormCard>
            <TextField label={t('profile.account.deleteType')} placeholder={CONFIRMATION} value={typed} onChange={setTyped} />
          </FormCard>
        </ActionSheet>
      ) : null}
    </>
  );
}

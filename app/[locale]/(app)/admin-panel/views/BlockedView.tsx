'use client';

// The blocked: Telegram ids, WhatsApp numbers, Google accounts and sign-in emails that cannot sign up again (plan
// docs/superpowers/plans/2026-10-27-app-ui-A-admin-panel.md, Design > Blocked; web sign-up spec §2.8). A row is the entry as the
// server shows it (always left to right: the id or number in full, a Google account by the last 4 of its id, an email masked),
// what kind it is and why; a tap opens a sheet with the reason and the date and one button, Unblock, which works at once. A
// failure is said in the sheet, which stays; success closes it and the list says so, or that the account is still suspended because it
// has another entry. (Blocking someone, and unblocking everything of theirs at once, is done from their profile.)

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Notice } from '@/components/app-ui/Notice';
import { ScreenHeader } from '@/components/app-ui/ScreenHeader';
import { FormCard } from '@/components/app-ui/form-kit';
import { ListRow } from '@/components/app-ui/ListRow';
import { isBusy } from '../data/admin-api';
import { dateTime24 } from '../data/format';
import type { BlocklistEntry } from '../data/types';
import type { useBlocklist } from '../data/use-blocklist';
import { ConfirmSheet } from '../sheets';
import { LoadFailed, Waiting } from './parts';

/** The word for each kind of entry (admin.blocked.*). */
const KIND_LABEL = { telegram: 'blocked.telegram', whatsapp: 'blocked.whatsapp', google: 'blocked.google', email: 'blocked.email' } as const;

export function BlockedView({ blocklist, onBack }: { blocklist: ReturnType<typeof useBlocklist>; onBack: () => void }) {
  const t = useTranslations('admin');
  const ui = useTranslations('ui');
  const locale = useLocale();
  const { load, unban } = blocklist;
  const [open, setOpen] = useState<BlocklistEntry | null>(null);
  const [failed, setFailed] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    void load();
  }, [load]);

  const kind = (entry: BlocklistEntry) => t(KIND_LABEL[entry.kind]);
  const reasonOf = (entry: BlocklistEntry) => entry.bannedReason?.trim() || t('blocked.reasonNone');
  const working = open !== null && blocklist.unbanning === open.id;

  const close = () => {
    if (working) return;
    setOpen(null);
    setFailed(false);
  };
  const confirm = async () => {
    if (!open) return;
    setFailed(false);
    const outcome = await unban(open);
    if (outcome.ok) {
      setOpen(null);
      setDone(outcome.stillBlocked ? t('blocked.stillBlocked') : t('blocked.unblocked'));
    } else if (!isBusy(outcome)) {
      setFailed(true);
    }
  };

  return (
    <>
      <ScreenHeader title={t('blocked.title')} backLabel={ui('back')} onBack={onBack} />
      <div className="ch-form-page ch-form-page-grouped">
        {done ? <Notice>{done}</Notice> : null}
        <p className="ch-form-fixed">{t('blocked.intro')}</p>
        {blocklist.status === 'failed' ? <LoadFailed onRetry={() => void load()} /> : null}
        {blocklist.status === 'loading' ? <Waiting /> : null}
        {blocklist.status === 'ready' && blocklist.entries.length === 0 ? <p className="ch-form-fixed">{t('blocked.empty')}</p> : null}
        {blocklist.entries.length > 0 ? (
          <FormCard>
            {blocklist.entries.map((entry) => (
              <ListRow
                key={entry.id}
                title={<bdi dir="ltr">{entry.shown}</bdi>}
                meta={
                  <>
                    <span className="ch-admin-line">{kind(entry)}</span>
                    <span className="ch-admin-line ch-admin-clamp">
                      <bdi dir="auto">{reasonOf(entry)}</bdi>
                    </span>
                  </>
                }
                onClick={() => {
                  setDone(null);
                  setFailed(false);
                  setOpen(entry);
                }}
              />
            ))}
          </FormCard>
        ) : null}
      </div>

      {open ? (
        <ConfirmSheet
          title={open.shown}
          body={kind(open)}
          confirmLabel={t('blocked.unblock')}
          cancelLabel={ui('cancel')}
          working={working}
          error={failed ? t('errors.unban') : null}
          onConfirm={() => void confirm()}
          onClose={close}
        >
          <p className="ch-admin-text" dir="auto">
            {reasonOf(open)}
          </p>
          <p className="ch-form-fixed">{t('blocked.blockedOn', { date: dateTime24(open.createdAt, locale) })}</p>
        </ConfirmSheet>
      ) : null}
    </>
  );
}

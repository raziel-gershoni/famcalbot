/**
 * Who may use Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md, decision 5): a plan with
 * the bot's AI events (voice_events: Pro, the trial, early adopters) and a calendar the person can use, the bot's own
 * two gates. The editor info shows the row by it, and the route asks it again.
 */

import type { UserConfig } from '../../types';
import { checkFeatureAccess } from '../subscription-service';
import { hasUsableCalendar } from '../calendar-provider';

export async function fillAllowed(user: UserConfig): Promise<boolean> {
  if (!(await checkFeatureAccess(user.id, 'voice_events')).allowed) return false;
  return hasUsableCalendar(user);
}

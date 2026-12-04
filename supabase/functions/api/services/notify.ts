// Delivers personal notifications (graded FR-F04, teacher digest FR-G04, review reminder BR-10, failed report
// FR-H05) over web push, Zalo (student's own private chat) and email, in that order, whichever is configured
// and reachable. BR-08 reminder rows are counters for the Zalo outbox and are never claimed here (SQL).
// • quiet hours: deferred without counting an attempt (grading notices respect quiet hours too, CLAUDE.md §5)
// • payloads never carry scores (FR-G02), and nothing personal is logged
import { resolveSettings } from '../../_shared/domain/config.ts';
import { channelOrder, renderNotification, toEmailHtml, toPlainText, type NotifyChannel } from '../../_shared/domain/notify.ts';
import { assertNoScores } from '../../_shared/domain/reminders.ts';
import { deferOutOfQuietHours, planRetry, splitMessage } from '../../_shared/domain/zalo.ts';
import type { Deps, NotificationItem } from '../deps.ts';

export interface NotifySummary { claimed: number; sent: number; retry: number; failed: number; deferred: number }

export async function dispatchNotifications(deps: Deps, limit = 50): Promise<NotifySummary> {
  const summary: NotifySummary = { claimed: 0, sent: 0, retry: 0, failed: 0, deferred: 0 };
  const items = await deps.admin.claimNotifications(limit);
  summary.claimed = items.length;
  for (const item of items) summary[await deliverOne(deps, item)]++;
  if (items.length) deps.log('info', 'notification dispatch', { ...summary });
  return summary;
}

async function deliverOne(deps: Deps, item: NotificationItem): Promise<'sent' | 'retry' | 'failed' | 'deferred'> {
  const s = resolveSettings(item.settings as never);
  const now = deps.now();
  const allowedAt = deferOutOfQuietHours(now, s);
  if (allowedAt.getTime() > now.getTime()) {
    await deps.admin.notificationResult(item.id, { outcome: 'deferred', nextAt: allowedAt });
    return 'deferred';
  }

  try {
    assertNoScores(item.payload);
  } catch {
    await deps.admin.notificationResult(item.id, { outcome: 'failed', error: 'payload_contains_score' });
    return 'failed';
  }
  const n = renderNotification(item.kind, item.payload);
  const channels = channelOrder({
    webPush: !!deps.push && item.push.length > 0,
    zalo: !!deps.bot && !!item.zaloChat,
    email: !!deps.email && !!item.email,
  });
  if (!channels.length) {
    await deps.admin.notificationResult(item.id, { outcome: 'failed', error: 'no_channel' });
    return 'failed';
  }

  const errors: string[] = [];
  for (const channel of channels) {
    try {
      if (await sendVia(deps, channel, item, n)) {
        await deps.admin.notificationResult(item.id, { outcome: 'sent', channel });
        return 'sent';
      }
      errors.push(`${channel}:unreachable`);
    } catch (e) {
      errors.push(`${channel}:${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const error = errors.join('; ').slice(0, 500);
  deps.log('warn', 'notification failed', { tenant_id: item.tenantId, notification_id: item.id, kind: item.kind, attempt: item.attempts + 1, error });
  const plan = planRetry(item.attempts + 1, now, s);
  if (plan.retry) {
    await deps.admin.notificationResult(item.id, { outcome: 'retry', error, nextAt: plan.at });
    return 'retry';
  }
  await deps.admin.notificationResult(item.id, { outcome: 'failed', error });
  return 'failed';
}

/** True when the channel accepted the message. */
async function sendVia(deps: Deps, channel: NotifyChannel, item: NotificationItem, n: ReturnType<typeof renderNotification>): Promise<boolean> {
  const base = deps.config.appBaseUrl;
  if (channel === 'web_push') {
    let ok = false;
    for (const sub of item.push) {
      const r = await deps.push!.send(sub, { title: n.title, body: n.body, url: `${base}${n.path}`, tag: n.tag });
      if (r.ok) ok = true;
      else if (r.gone) await deps.admin.pushSubscriptionGone(sub.endpoint);
    }
    return ok;
  }
  if (channel === 'zalo') {
    for (const chunk of splitMessage(toPlainText(n, base))) await deps.bot!.sendMessage(item.zaloChat!, chunk);
    return true;
  }
  await deps.email!.send({ to: item.email!, subject: n.title, text: toPlainText(n, base), html: toEmailHtml(n, base) });
  return true;
}

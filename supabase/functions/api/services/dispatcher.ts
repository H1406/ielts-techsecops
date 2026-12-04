// Sends due outbox messages through the Zalo Bot API (FR-G01, FR-H05).
// • quiet hours 22:00–07:00 (tenant window ∪ hard BR-08 window): deferred, not counted as an attempt
// • 3 retries within 2 h, then failed + teacher notified (SQL side)
// • a guardian report gets a fresh guardian token per attempt; only its hash is stored
// • personal messages never go to a group, group messages never to a person (kindMatchesChat)
import { resolveSettings } from '../../_shared/domain/config.ts';
import {
  appendLink, deferOutOfQuietHours, kindMatchesChat, planRetry, splitMessage, ZALO_TEXT,
} from '../../_shared/domain/zalo.ts';
import type { Deps, OutboxItem } from '../deps.ts';
import { randomToken, sha256Hex } from '../lib/crypto.ts';

export interface DispatchSummary { claimed: number; sent: number; retry: number; failed: number; deferred: number; cancelled: number }

export async function dispatchOutbox(deps: Deps, limit = 50): Promise<DispatchSummary> {
  const summary: DispatchSummary = { claimed: 0, sent: 0, retry: 0, failed: 0, deferred: 0, cancelled: 0 };
  const items = await deps.admin.claimOutbox(limit);
  summary.claimed = items.length;
  for (const item of items) {
    const outcome = await dispatchOne(deps, item);
    summary[outcome]++;
  }
  if (items.length) deps.log('info', 'zalo dispatch', { ...summary });
  return summary;
}

async function dispatchOne(deps: Deps, item: OutboxItem): Promise<'sent' | 'retry' | 'failed' | 'deferred' | 'cancelled'> {
  const s = resolveSettings(item.settings as never);
  const now = deps.now();

  if (!item.chatActive) {
    await deps.admin.outboxResult(item.id, { outcome: 'cancelled', error: 'chat_unlinked' });
    return 'cancelled';
  }
  if (!kindMatchesChat(item.kind, item.chatKind)) {
    await deps.admin.outboxResult(item.id, { outcome: 'failed', error: 'kind_chat_mismatch' });
    return 'failed';
  }
  if (item.chatKind === 'group' && !deps.config.zaloGroupsEnabled) {
    await deps.admin.outboxResult(item.id, { outcome: 'cancelled', error: 'groups_disabled' });
    return 'cancelled';
  }
  const allowedAt = deferOutOfQuietHours(now, s);
  if (allowedAt.getTime() > now.getTime()) {
    await deps.admin.outboxResult(item.id, { outcome: 'deferred', nextAt: allowedAt });
    return 'deferred';
  }

  try {
    if (!deps.bot) throw new Error('zalo_bot_not_configured');
    let text = item.body;
    if (item.linkKind === 'guardian_token') {
      const token = randomToken(deps.randomBytes(32));
      const issued = await deps.admin.issueGuardianToken(item.guardianLinkId!, await sha256Hex(token));
      if (!issued) {
        await deps.admin.outboxResult(item.id, { outcome: 'failed', error: 'guardian_link_revoked' });
        return 'failed';
      }
      text = appendLink(text, ZALO_TEXT.vi.detailLink, `${deps.config.appBaseUrl}/r#${token}`);
    } else if (item.linkKind === 'app') {
      text = appendLink(text, ZALO_TEXT.vi.openApp, deps.config.appBaseUrl);
    }
    const ids: string[] = [];
    for (const chunk of splitMessage(text)) {
      const r = await deps.bot.sendMessage(item.chatId, chunk);
      if (r.messageId) ids.push(r.messageId);
    }
    await deps.admin.outboxResult(item.id, { outcome: 'sent', messageIds: ids });
    return 'sent';
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const plan = planRetry(item.attempts + 1, now, s);
    deps.log('warn', 'zalo send failed', { tenant_id: item.tenantId, outbox_id: item.id, attempt: item.attempts + 1, error });
    if (plan.retry) {
      await deps.admin.outboxResult(item.id, { outcome: 'retry', error, nextAt: plan.at });
      return 'retry';
    }
    await deps.admin.outboxResult(item.id, { outcome: 'failed', error });
    return 'failed';
  }
}

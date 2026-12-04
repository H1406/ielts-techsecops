// Inbound Zalo Bot messages: link a chat with a one-time code, record consent, stop, help.
// In groups Zalo only delivers messages that @mention the bot or reply to it, so every group command
// starts with a mention; parseBotCommand handles that.
import {
  CONSENT_TEXT_VERSION, linkAllowedInChat, normalizeLinkCode, parseBotCommand, ZALO_TEXT, type InboundMessage,
} from '../../_shared/domain/zalo.ts';
import type { Deps } from '../deps.ts';
import { sha256Hex } from '../lib/crypto.ts';

export type InboundOutcome =
  | 'ignored_bot' | 'duplicate' | 'linked' | 'link_rejected' | 'consent_recorded' | 'consent_none'
  | 'stopped' | 'help' | 'groups_disabled';

const T = ZALO_TEXT.vi;

export async function handleInbound(deps: Deps, msg: InboundMessage): Promise<{ outcome: InboundOutcome; reply: string | null }> {
  if (msg.fromIsBot) return { outcome: 'ignored_bot', reply: null };
  if (!(await deps.admin.inboundOnce(msg.messageId, msg.chatId))) return { outcome: 'duplicate', reply: null };

  const command = parseBotCommand(msg.text);
  const result = await decide(deps, msg, command);
  if (result.reply && deps.bot) {
    try {
      await deps.bot.sendMessage(msg.chatId, result.reply);
    } catch (e) {
      deps.log('warn', 'zalo reply failed', { error: e instanceof Error ? e.message : String(e), outcome: result.outcome });
    }
  }
  deps.log('info', 'zalo inbound handled', { outcome: result.outcome, chat_kind: msg.chatKind, event: msg.eventName });
  return result;
}

async function decide(deps: Deps, msg: InboundMessage, command: ReturnType<typeof parseBotCommand>): Promise<{ outcome: InboundOutcome; reply: string | null }> {
  if (msg.chatKind === 'group' && !deps.config.zaloGroupsEnabled) {
    return { outcome: 'groups_disabled', reply: command.cmd === 'unknown' ? null : T.groupsDisabled };
  }
  switch (command.cmd) {
    case 'link': {
      const code = normalizeLinkCode(command.code)!;
      const r = await deps.admin.redeemLinkCode(await sha256Hex(code), msg.chatId, msg.chatKind, msg.fromName, msg.fromId);
      if (r.status === 'invalid') return { outcome: 'link_rejected', reply: T.invalidCode };
      if (r.status === 'needs_group') return { outcome: 'link_rejected', reply: T.codeNeedsGroup };
      if (r.status !== 'linked') return { outcome: 'link_rejected', reply: T.codeNeedsPrivate };
      // Defence in depth: the database enforces the same rule.
      /* c8 ignore next */
      if (!linkAllowedInChat(r.targetKind, msg.chatKind)) return { outcome: 'link_rejected', reply: T.invalidCode };
      const label = r.label ?? '';
      if (r.targetKind === 'class_group') return { outcome: 'linked', reply: T.linkedGroup(label) };
      if (r.targetKind === 'student') return { outcome: 'linked', reply: T.linkedStudent(label) };
      const reply = r.needsConsent ? `${T.linkedGuardian(label)}\n${T.consentPrompt(label)}` : T.linkedGuardian(label);
      return { outcome: 'linked', reply };
    }
    case 'consent': {
      if (msg.chatKind !== 'private') return { outcome: 'consent_none', reply: T.codeNeedsPrivate };
      const n = await deps.admin.recordConsent(msg.chatId, msg.fromId, msg.fromName, CONSENT_TEXT_VERSION);
      return n > 0 ? { outcome: 'consent_recorded', reply: T.consentRecorded } : { outcome: 'consent_none', reply: T.consentNothing };
    }
    case 'stop': {
      const n = await deps.admin.unlinkByChat(msg.chatId);
      return { outcome: 'stopped', reply: n > 0 ? T.stopped : T.notLinked };
    }
    case 'help':
      return { outcome: 'help', reply: T.help };
    default:
      // Unknown text: help in private chats; stay quiet in groups (people may reply to the bot casually).
      return { outcome: 'help', reply: msg.chatKind === 'private' ? T.help : null };
  }
}

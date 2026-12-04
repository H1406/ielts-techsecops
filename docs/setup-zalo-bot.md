# Zalo bot: research, decision and setup

Q2 is answered: **weekly reports go to parents through Zalo, both in class groups and to individual parents.**
This page records which Zalo product we use, what it can and cannot do, and how to switch it on.
Research as of December 2026. Re-check the limits before relying on them, because Zalo changes these products often.

## 1. The three Zalo options

| | **Zalo Bot Platform** (chosen) | **Zalo Official Account (OA) API** | **ZNS** (Zalo Notification Service) |
|---|---|---|---|
| What it is | A bot account made in the *Zalo Bot Creator* mini app, driven by a token. It works like Telegram or Discord bots. | The business page API: "consultation" messages to followers, plus group management (GMF) | Template messages sent to a **phone number** through a verified OA |
| 1:1 with a parent | Yes, once the parent has messaged the bot. The bot then has the chat id. | Only to followers. Free within 48 h of the parent's last interaction, paid after that. OpenAPI sending is reported to stop 7 days after the last interaction ([quasa.io](https://quasa.io/vi/media/chon-goi-zalo-oa-the-nao-khi-api-chi-mo-tu-tang-truong)). | Yes, with no follow needed, but every template is pre-approved, ≤ 400 characters ([Infobip](https://www.infobip.com/docs/zalo/message-types)), and each message has a fee |
| Class groups | **Internal preview.** A group leader adds the bot through its invite link. In groups the bot only receives messages that @mention it or reply to it, and it gets the group id from `chat.id` ([Zalo docs](https://docs.zaloplatforms.com/docs/BOT/best-practices/build-bot-interaction-with-group)). | GMF groups owned by the OA (needs a paid package and quota) | No |
| Cost | Free | API only on the *Tăng trưởng* (2.5 M VND/yr) or *Toàn diện* (6 M VND/yr) package, plus a fee per message outside the free window | Fee per message, and a verified business OA is required |
| Fits R1 (1 teacher, cost ceiling Q9) | ✅ | ⚠️ cost, and the 48 h / 7-day window misses a Sunday report | ⚠️ cost, and no groups |

**Decision: Zalo Bot Platform.** It is the only option where one bot handles both groups and individual
parents, in the way the teacher described ("like a Discord bot"). It is also free, which matters under Q9. The integration is a small
HTTP API (`https://bot-api.zaloplatforms.com/bot<TOKEN>/<method>`): `getMe`, `setWebhook` (with `secret_token`,
echoed back in the `X-Bot-Api-Secret-Token` header), `getWebhookInfo`, `deleteWebhook`, and `sendMessage` (text, 1–2000 characters)
([API reference](https://context7.com/websites/bot_zaloplatforms/llms.txt)).

ZNS remains the fallback for parents who never message the bot. The outbox and channel design leave room for it,
but it is not built yet, because it needs a verified OA, approved templates and a budget.

## 2. Honest limits, and how the code handles them

| Limit | What the code does |
|---|---|
| Group support is an **internal preview** on Zalo's side. Sending into a group without a fresh mention is not documented. | Groups are behind `ZALO_GROUPS_ENABLED` (default on). A failed group send follows the normal retry path and shows up in the logs. Groups only ever get class-level messages. |
| The value of `chat.chat_type` for groups is undocumented (the samples show `PRIVATE`). | **Fail closed:** only an explicit `PRIVATE` counts as 1:1. Anything else is treated as a group, so a personal code or report can never go to a group by mistake. The database enforces the same rule with a CHECK constraint. |
| In a group the bot only sees @mentions and replies. | Linking a group works by @mentioning the bot with the class code: `@<bot> /link ABCDE-FGHJK`. |
| A bot can't message someone who never wrote to it. | That is what the link code is for. The parent sends `/link <code>` in a private chat. |
| No delivery or read receipts. Rate limits are undocumented. | "Sent" means Zalo accepted the message (it returned a `message_id`). "Opened" means the parent opened the report link (FR-H05 tracking). There are 3 retries within 2 h, and after that the teacher is notified and can retry. |
| Text is capped at 2000 characters. | Long messages are split on line breaks. |

**Privacy (BR-06, FR-I03, Law 91/2025/QH15).** A class group is shared by many families, so it **never** receives
a student's name, figures or grades. It only gets task reminders (task titles and due times) and the notice "the weekly
reports have been sent privately". Each student's report goes **only** to a private chat with a guardian who
consented, or to the student. Consent is taken in the private chat: the parent replies `/dongy` to a consent text,
and the bot records who, when, which text version and the channel (`guardian_links.consent_record.via = 'zalo_bot'`).

## 3. How it works

```
Teacher (web/API)                 Parent / group                     Scheduler (pg_cron, 5 min)
POST /api/zalo/link-codes  ──►  code ABCDE-FGHJK (72 h, once)
                                 private: "/link ABCDE-FGHJK"
                                 group:   "@bot /link ABCDE-FGHJK"
          Zalo ──► POST /api/zalo/webhook ──► zalo_chats row (+ consent prompt → "/dongy")
                                                                     07:00 / 20:00 reminders → zalo_outbox
                                                                     Sun 19:00 send_reports  → zalo_outbox
                                                                     every tick: dispatcher → sendMessage
                                                                       • quiet hours 22:00–07:00: defer
                                                                       • 3 retries / 2 h → failed + teacher notified
GET /api/zalo/deliveries  ◄── report_deliveries (sent / opened / failed, sentRate vs ≥ 98%)
```

Bot commands: `/link <code>` (or just the code), `/dongy` (consent), `/stop` (unlink this chat and cancel
pending messages), `/help`. Vietnamese aliases work too: `/lienket`, `/huy`, "đồng ý".

## 4. Setup

1. In the Zalo app, open the **Zalo Bot Creator** mini app, create the bot and copy its **token**.
2. Set the function secrets:

   ```bash
   npx supabase secrets set \
     ZALO_BOT_TOKEN='<token from Zalo Bot Creator>' \
     ZALO_WEBHOOK_SECRET=$(openssl rand -hex 32) \
     OPS_SECRET=$(openssl rand -hex 32) \
     PUBLIC_API_URL=https://<project-ref>.supabase.co/functions/v1
   npx supabase functions deploy api --no-verify-jwt
   ```

3. Register the webhook. You can do it in Swagger UI (`/functions/v1/api/docs` → **Ops → POST /api/ops/zalo/webhook**) or with curl:

   ```bash
   curl -X POST https://<project-ref>.supabase.co/functions/v1/api/ops/zalo/webhook -H "x-ops-secret: $OPS_SECRET"
   curl https://<project-ref>.supabase.co/functions/v1/api/ops/zalo/bot -H "x-ops-secret: $OPS_SECRET"   # check
   ```

4. To link a guardian, call `POST /api/zalo/link-codes` with `{ "targetKind": "guardian", "targetId": "<guardian_links.id>" }` and give the code to the parent.
   To link a class group, use `class_group` with the class id. A group leader adds the bot to the group, and someone sends `@<bot> /link <code>` there.

## 5. Try it locally without credentials

```bash
cd supabase/functions && deno task api:dev     # http://localhost:8787/api/docs
```

The demo uses in-memory data and a fake bot. The startup log prints the bearer tokens (`demo-owner`, `demo-assistant`), the secrets, the demo ids
and three ready-made codes: `GUARD-22222` (guardian), `STUDY-22222` (student) and `GRPAA-22222` (class group).
Send them to `POST /api/zalo/webhook` with the example body Swagger shows.

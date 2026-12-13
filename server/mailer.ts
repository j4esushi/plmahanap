import nodemailer, { type Transporter } from 'nodemailer';
import { waitUntil } from '@vercel/functions';
import { checkRateLimit, db, runAfterCommit } from './db.ts';
import { getEnv, type SmtpConfig } from './env.ts';

/**
 * Outbound email for alerts (claims, messages, matches, moderation and server errors).
 * OTP codes keep their own synchronous path in auth.ts, because the caller must know
 * whether delivery succeeded.
 *
 * Alert emails are best-effort: they are scheduled after the database transaction commits
 * and kept alive with waitUntil, so a slow or failing SMTP server never blocks or breaks
 * the request that triggered them.
 */

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
}

type SendFn = (smtp: SmtpConfig, email: OutgoingEmail) => Promise<void>;

let cachedTransport: { key: string; transporter: Transporter } | null = null;

function getTransporter(smtp: SmtpConfig): Transporter {
  const key = `${smtp.host}:${smtp.port}:${smtp.user}`;
  if (!cachedTransport || cachedTransport.key !== key) {
    cachedTransport = {
      key,
      transporter: nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        auth: { user: smtp.user, pass: smtp.pass },
      }),
    };
  }
  return cachedTransport.transporter;
}

const defaultSend: SendFn = async (smtp, email) => {
  await getTransporter(smtp).sendMail({ from: smtp.from, ...email });
};

/**
 * Logs in to the SMTP server without sending anything, for the daily health record.
 * Returns only a status and a short error code: never the server's message, which could echo account details.
 */
export async function checkSmtpLogin(): Promise<{ status: 'ok' | 'not_configured' | 'failed'; code?: string }> {
  const smtp = getEnv().smtp;
  if (!smtp) return { status: 'not_configured' };
  try {
    await getTransporter(smtp).verify();
    return { status: 'ok' };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code).slice(0, 32) : 'UNKNOWN';
    return { status: 'failed', code };
  }
}

let sendImpl: SendFn = defaultSend;
const sentLog: OutgoingEmail[] = [];

/** Test hook: capture outgoing emails instead of sending them. Pass null to restore SMTP. */
export function setEmailSenderForTests(fn: SendFn | null): void {
  sendImpl = fn ?? defaultSend;
}

/** Test hook: emails "sent" while no SMTP is configured (local dev and tests). */
export function getLocalEmailLog(): readonly OutgoingEmail[] {
  return sentLog;
}

const pending = new Set<Promise<unknown>>();

/** Test hook: resolves once every scheduled background email has finished. */
export async function flushPendingEmails(): Promise<void> {
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
}

function keepAlive(promise: Promise<unknown>): void {
  pending.add(promise);
  void promise.finally(() => pending.delete(promise));
  try {
    waitUntil(promise);
  } catch {
    // Not running inside a Vercel request: the promise simply runs to completion.
  }
}

export async function sendEmailNow(email: OutgoingEmail): Promise<boolean> {
  const smtp = getEnv().smtp;
  if (!smtp) {
    sentLog.push(email);
    if (sentLog.length > 200) sentLog.shift();
    return false;
  }
  await sendImpl(smtp, email);
  return true;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function absoluteAppUrl(pathname: string): string {
  const base = getEnv().appUrl || 'http://localhost:3000';
  return new URL(pathname.startsWith('/') ? pathname : `/${pathname}`, base).toString();
}

export function buildAlertEmail(params: {
  to: string;
  title: string;
  body: string;
  linkPath: string;
  footer?: string;
}): OutgoingEmail {
  const link = absoluteAppUrl(params.linkPath);
  const settings = absoluteAppUrl('/profile');
  const footer =
    params.footer ??
    `You get this email because alerts are on for your PLMahanap account. Turn them off in your profile: ${settings}`;
  return {
    to: params.to,
    subject: `PLMahanap: ${params.title}`.slice(0, 200),
    text: `${params.title}\n\n${params.body}\n\nOpen PLMahanap: ${link}\n\n—\n${footer}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b1b1f;max-width:560px">
<p style="font-size:17px;font-weight:700;margin:0 0 8px">${escapeHtml(params.title)}</p>
<p style="margin:0 0 16px;white-space:pre-line">${escapeHtml(params.body)}</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(link)}" style="background:#0B192C;color:#ffffff;padding:10px 16px;border-radius:8px;text-decoration:none;display:inline-block">Open PLMahanap</a></p>
<p style="font-size:12px;color:#6b6b73;margin:0">${escapeHtml(footer)}</p>
</div>`,
  };
}

/** Which profile toggle controls emails for each notification kind. */
type AlertGroup = 'claim_updates' | 'smart_alerts' | 'moderation';

const KIND_GROUPS: Record<string, AlertGroup> = {
  verification_pending: 'claim_updates',
  claim_approved: 'claim_updates',
  claim_declined: 'claim_updates',
  returned: 'claim_updates',
  message: 'claim_updates',
  listing_withdrawn: 'claim_updates',
  listing_archived: 'claim_updates',
  listing_restored: 'claim_updates',
  smart_match: 'smart_alerts',
  moderation: 'moderation',
  role_changed: 'moderation',
};

/** Chat emails are throttled so a conversation sends at most one email per user per window. */
export const MESSAGE_EMAIL_WINDOW_MS = 30 * 60 * 1000;

export function shouldEmailForPreferences(
  kind: string,
  prefs: { preferred_contact: string; notif_claim_updates: unknown; notif_smart_alerts: unknown; is_suspended: unknown }
): boolean {
  if (prefs.is_suspended === true || prefs.is_suspended === 1) return false;
  if (prefs.preferred_contact !== 'PLM Email & In-App Alerts') return false;
  const group = KIND_GROUPS[kind];
  if (!group) return false;
  if (group === 'claim_updates') return Boolean(prefs.notif_claim_updates);
  if (group === 'smart_alerts') return Boolean(prefs.notif_smart_alerts);
  return true;
}

async function deliverNotificationEmail(
  userId: string,
  kind: string,
  title: string,
  body: string,
  linkPath: string
): Promise<void> {
  const user = await db
    .prepare(
      'SELECT email, preferred_contact, notif_claim_updates, notif_smart_alerts, is_suspended FROM profiles WHERE id = ?'
    )
    .get<{
      email: string;
      preferred_contact: string;
      notif_claim_updates: unknown;
      notif_smart_alerts: unknown;
      is_suspended: unknown;
    }>(userId);
  if (!user || !shouldEmailForPreferences(kind, user)) return;

  if (kind === 'message') {
    const gate = await checkRateLimit(`email:message:${userId}`, 1, MESSAGE_EMAIL_WINDOW_MS);
    if (!gate.allowed) return;
  }
  // Global safety valve per recipient (Gmail allows ~500 emails/day per sending account).
  const daily = await checkRateLimit(`email:any:${userId}`, 40, 24 * 60 * 60 * 1000);
  if (!daily.allowed) return;

  await sendEmailNow(buildAlertEmail({ to: String(user.email), title, body, linkPath }));
}

/**
 * Schedules an email copy of an in-app notification, honouring the recipient's preferences.
 * Safe to call inside a transaction: nothing is sent unless the transaction commits.
 */
export function queueNotificationEmail(
  userId: string,
  kind: string,
  title: string,
  body: string,
  linkPath: string
): void {
  runAfterCommit(() => {
    keepAlive(
      deliverNotificationEmail(userId, kind, title, body, linkPath).catch((err) => {
        console.error(`Alert email (${kind}) failed:`, err instanceof Error ? err.message : 'Send failure');
      })
    );
  });
}

/**
 * Emails the operator about a server error. Throttled per error signature so a failing
 * endpoint sends at most one email every 30 minutes.
 */
export function queueErrorAlert(params: { signature: string; summary: string; details: string }): void {
  const to = getEnv().alertEmail;
  if (!to) return;
  keepAlive(
    (async () => {
      const gate = await checkRateLimit(`alert:${params.signature}`.slice(0, 180), 1, 30 * 60 * 1000);
      if (!gate.allowed) return;
      await sendEmailNow(
        buildAlertEmail({
          to,
          title: `Server error: ${params.summary}`.slice(0, 150),
          body: params.details.slice(0, 2000),
          linkPath: '/',
          footer:
            'Sent by the PLMahanap server. Repeats of the same error are muted for 30 minutes. Check Vercel → plmahanap → Logs for details.',
        })
      );
    })().catch((err) => {
      console.error('Error alert email failed:', err instanceof Error ? err.message : 'Send failure');
    })
  );
}

/**
 * Emails the site operator (ALERT_EMAIL, or SMTP_USER) about new feedback.
 * Capped at 100 emails a day so a flood of submissions cannot exhaust the Gmail quota;
 * everything is still stored and visible in the Moderator Console.
 */
export function queueFeedbackEmail(params: { title: string; body: string; replyTo?: string | null }): void {
  const to = getEnv().alertEmail;
  if (!to) return;
  keepAlive(
    (async () => {
      const gate = await checkRateLimit('email:feedback', 100, 24 * 60 * 60 * 1000);
      if (!gate.allowed) return;
      const email = buildAlertEmail({
        to,
        title: params.title,
        body: params.body,
        linkPath: '/admin#feedback-mgmt',
        footer: params.replyTo
          ? 'Reply to this email to answer the sender directly. All feedback is also listed in Moderator Console → Feedback.'
          : 'The sender left no email address. All feedback is listed in Moderator Console → Feedback.',
      });
      if (params.replyTo) email.replyTo = params.replyTo;
      await sendEmailNow(email);
    })().catch((err) => {
      console.error('Feedback email failed:', err instanceof Error ? err.message : 'Send failure');
    })
  );
}

/**
 * Tells the previous address that the account's login email was changed, so an owner who did not
 * make the change can react. Sent regardless of alert preferences; never includes the new address in full.
 */
export function queueEmailChangedNotice(params: { previousEmail: string; maskedNewEmail: string }): void {
  keepAlive(
    sendEmailNow(
      buildAlertEmail({
        to: params.previousEmail,
        title: 'Your PLMahanap login email was changed',
        body: `The login email of your PLMahanap account was changed to ${params.maskedNewEmail}. From now on, sign-in, password resets and alerts use the new address.\n\nIf you did not make this change, reply to this email or contact the PLMahanap moderators right away.`,
        linkPath: '/login',
        footer: 'This security notice is sent to your previous address whenever the login email changes.',
      })
    ).catch((err) => {
      console.error('Email-change notice failed:', err instanceof Error ? err.message : 'Send failure');
    })
  );
}

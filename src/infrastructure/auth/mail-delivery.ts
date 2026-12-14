/**
 * @fileoverview Password-reset delivery over an HTTP mail API (no native dependencies).
 *
 * A public deployment cannot leave password recovery as a `console.log`: the user never sees it and
 * the account is effectively locked out. This module turns the reset token into a real letter while
 * staying dependency-free, so the Docker image and the lockfile do not grow.
 *
 * Two providers are supported out of the box, both over plain HTTPS:
 * - `resend` — `POST https://api.resend.com/emails` (`MAIL_API_KEY` starts with `re_`);
 * - `postmark` — `POST https://api.postmarkapp.com/email` (`MAIL_API_KEY` is the server token).
 *
 * Anything unreachable is reported to the caller, which keeps the API response identical (a reset
 * request never reveals whether an account exists) but records the failure in the auth audit log.
 */

export type MailProvider = 'resend' | 'postmark' | 'none' | 'console';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailConfig {
  provider: MailProvider;
  apiKey?: string;
  from: string;
  /** Overridable for self-hosted compatible gateways. */
  endpoint?: string;
  /** Public base URL used to build the reset link. */
  appUrl: string;
}

export interface MailResult {
  sent: boolean;
  error?: string;
}

export function readMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const provider = (env.AUTH_RESET_DELIVERY ?? '').trim().toLowerCase();
  const normalized: MailProvider =
    provider === 'resend' || provider === 'postmark'
      ? (provider as MailProvider)
      : provider === 'console'
        ? 'console'
        : 'none';

  return {
    provider: normalized,
    apiKey: env.MAIL_API_KEY?.trim() || undefined,
    from: env.MAIL_FROM?.trim() || 'Treeline Tracker <no-reply@treeline.app>',
    endpoint: env.MAIL_API_URL?.trim() || undefined,
    appUrl: (env.APP_PUBLIC_URL ?? '').trim().replace(/\/+$/, ''),
  };
}

/** Fails fast at startup when delivery is configured but incomplete. */
export function validateMailConfig(config: MailConfig): string[] {
  const problems: string[] = [];
  if (config.provider === 'resend' || config.provider === 'postmark') {
    if (!config.apiKey) problems.push('MAIL_API_KEY не задан, хотя AUTH_RESET_DELIVERY требует отправки писем');
    if (!config.appUrl) problems.push('APP_PUBLIC_URL не задан: ссылка в письме будет неполной');
    if (!config.from.includes('@')) problems.push('MAIL_FROM не похож на адрес отправителя');
  }
  return problems;
}

export function buildResetLink(appUrl: string, token: string): string {
  const base = appUrl.replace(/\/+$/, '');
  const query = `reset_token=${encodeURIComponent(token)}`;
  return base ? `${base}/?${query}` : `/?${query}`;
}

export function renderResetLetter(link: string, ttlMinutes = 30): { subject: string; text: string; html: string } {
  const subject = 'Восстановление доступа к Treeline Tracker';
  const text = [
    'Вы запросили восстановление пароля в Treeline Tracker.',
    '',
    `Ссылка действует ${ttlMinutes} минут и работает один раз: ${link}`,
    '',
    'Если вы не запрашивали восстановление — просто проигнорируйте письмо: пароль останется прежним.',
  ].join('\n');

  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.55;color:#111">',
    '<h2 style="margin:0 0 12px;font-size:18px">Восстановление доступа</h2>',
    '<p>Вы запросили восстановление пароля в Treeline Tracker.</p>',
    `<p><a href="${link}" style="display:inline-block;padding:10px 16px;background:#0f766e;color:#fff;border-radius:8px;text-decoration:none">Задать новый пароль</a></p>`,
    `<p style="color:#555;font-size:13px">Ссылка действует ${ttlMinutes} минут и работает один раз.</p>`,
    '<p style="color:#555;font-size:13px">Если вы не запрашивали восстановление — проигнорируйте письмо.</p>',
    '</div>',
  ].join('');

  return { subject, text, html };
}

function endpointFor(config: MailConfig): { url: string; body: (message: MailMessage) => unknown; headers: Record<string, string> } {
  if (config.provider === 'postmark') {
    return {
      url: config.endpoint ?? 'https://api.postmarkapp.com/email',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'X-Postmark-Server-Token': config.apiKey ?? '' },
      body: (message) => ({
        From: config.from,
        To: message.to,
        Subject: message.subject,
        TextBody: message.text,
        HtmlBody: message.html ?? message.text,
        MessageStream: 'outbound',
      }),
    };
  }

  return {
    url: config.endpoint ?? 'https://api.resend.com/emails',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey ?? ''}` },
    body: (message) => ({ from: config.from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
  };
}

/**
 * Sends one message. Never throws: the caller decides what to do with a delivery failure.
 */
export async function sendMail(
  config: MailConfig,
  message: MailMessage,
  fetcher: typeof fetch = fetch,
  timeoutMs = 10_000
): Promise<MailResult> {
  if (config.provider === 'console') {
    console.info(`[mail:console] to=${message.to} subject="${message.subject}"\n${message.text}`);
    return { sent: true };
  }
  if (config.provider === 'none') {
    return { sent: false, error: 'Доставка почты не настроена (AUTH_RESET_DELIVERY)' };
  }

  const { url, body, headers } = endpointFor(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body(message)),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      return { sent: false, error: `Почтовый API ответил ${response.status}: ${detail.slice(0, 200)}` };
    }
    return { sent: true };
  } catch (error) {
    return { sent: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

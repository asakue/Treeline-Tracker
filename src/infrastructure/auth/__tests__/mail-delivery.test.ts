import { describe, expect, it, vi } from 'vitest';
import {
  buildResetLink,
  readMailConfig,
  renderResetLetter,
  sendMail,
  validateMailConfig,
} from '@/infrastructure/auth/mail-delivery';

describe('readMailConfig', () => {
  it('treats an unknown provider as "no delivery" instead of guessing', () => {
    expect(readMailConfig({ AUTH_RESET_DELIVERY: 'smtp-какой-то' } as unknown as NodeJS.ProcessEnv).provider).toBe('none');
  });

  it('reads resend/postmark and strips trailing slashes from the public URL', () => {
    const config = readMailConfig({
      AUTH_RESET_DELIVERY: 'Resend',
      MAIL_API_KEY: 're_test',
      MAIL_FROM: 'Treeline <no-reply@treeline.app>',
      APP_PUBLIC_URL: 'https://treeline.example/',
    } as unknown as NodeJS.ProcessEnv);

    expect(config.provider).toBe('resend');
    expect(config.apiKey).toBe('re_test');
    expect(config.appUrl).toBe('https://treeline.example');
    expect(config.from).toContain('no-reply@treeline.app');
  });

  it('falls back to a sane sender when MAIL_FROM is missing', () => {
    expect(readMailConfig({} as unknown as NodeJS.ProcessEnv).from).toContain('@');
  });
});

describe('validateMailConfig', () => {
  it('lists every missing piece before the first letter is lost', () => {
    const problems = validateMailConfig({ provider: 'resend', from: 'Treeline', appUrl: '', apiKey: undefined });
    expect(problems).toHaveLength(3);
    expect(problems.join(' ')).toContain('MAIL_API_KEY');
    expect(problems.join(' ')).toContain('APP_PUBLIC_URL');
  });

  it('is silent for a console or disabled setup', () => {
    const base = { from: 'x', appUrl: 'https://e.com', apiKey: 'k' };
    expect(validateMailConfig({ ...base, provider: 'console' })).toEqual([]);
    expect(validateMailConfig({ ...base, provider: 'none' })).toEqual([]);
  });
});

describe('buildResetLink', () => {
  it('builds an absolute, encoded link', () => {
    expect(buildResetLink('https://treeline.example', 'a b&c')).toBe(
      'https://treeline.example/?reset_token=a%20b%26c'
    );
  });

  it('still yields a usable relative link without a public URL', () => {
    expect(buildResetLink('', 'tok')).toBe('/?reset_token=tok');
  });
});

describe('renderResetLetter', () => {
  it('puts the link, the TTL and the "ignore this" note into the letter', () => {
    const letter = renderResetLetter('https://t.example/?reset_token=abc', 30);
    expect(letter.subject).toContain('Treeline');
    expect(letter.text).toContain('https://t.example/?reset_token=abc');
    expect(letter.text).toContain('30 минут');
    expect(letter.html).toContain('href="https://t.example/?reset_token=abc"');
    expect(letter.text).toContain('не запрашивали');
  });
});

describe('sendMail', () => {
  const config = { provider: 'resend' as const, apiKey: 're_x', from: 'T <t@e.com>', appUrl: 'https://e.com' };
  const message = { to: 'user@e.com', subject: 'Восстановление', text: 'ссылка' };

  it('posts to the provider API with the key in the header', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    const result = await sendMail(config, message, fetcher as unknown as typeof fetch);

    expect(result.sent).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer re_x');
    expect(JSON.parse(String(init.body)).to).toEqual(['user@e.com']);
  });

  it('uses the Postmark endpoint and header for that provider', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    await sendMail({ ...config, provider: 'postmark' }, message, fetcher as unknown as typeof fetch);

    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.postmarkapp.com/email');
    expect((init.headers as Record<string, string>)['X-Postmark-Server-Token']).toBe('re_x');
    expect(JSON.parse(String(init.body)).MessageStream).toBe('outbound');
  });

  it('reports a provider error instead of pretending the letter was delivered', async () => {
    const fetcher = vi.fn(async () => new Response('domain not verified', { status: 403 }));
    const result = await sendMail(config, message, fetcher as unknown as typeof fetch);
    expect(result.sent).toBe(false);
    expect(result.error).toContain('403');
  });

  it('never throws when the network fails', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const result = await sendMail(config, message, fetcher as unknown as typeof fetch);
    expect(result.sent).toBe(false);
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('refuses to claim delivery when nothing is configured', async () => {
    const result = await sendMail({ ...config, provider: 'none' }, message);
    expect(result.sent).toBe(false);
    expect(result.error).toContain('AUTH_RESET_DELIVERY');
  });
});

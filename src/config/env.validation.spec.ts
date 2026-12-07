import { validateEnv } from './env.validation';

describe('validateEnv mail settings', () => {
  const base = {
    MONGODB_URI: 'mongodb+srv://cluster.example.net/app',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    EMAIL_FROM: 'WebLaud <noreply@weblaud.com>',
    MAIL_ADMIN: 'admin@weblaud.com',
  };
  const production = {
    ...base,
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://weblaud.com',
    ADMIN_BASE_URL: 'https://weblaud.com/cpadmin',
    PORTAL_URL: 'https://weblaud.com/portal',
  };
  const smtp = { MAIL_HOST: '127.0.0.1', MAIL_USER: 'u', MAIL_PASS: 'p' };
  const resend = { RESEND_API_KEY: 're_abcd1234_EFGH5678' };

  it('accepts Resend alone in production', () => {
    expect(() => validateEnv({ ...production, ...resend })).not.toThrow();
  });

  it('rejects SMTP in place of Resend in production', () => {
    expect(() => validateEnv({ ...production, ...smtp })).toThrow(
      'RESEND_API_KEY is required',
    );
  });

  it('accepts SMTP outside production, for Mailpit', () => {
    expect(() => validateEnv({ ...base, ...smtp })).not.toThrow();
    expect(() => validateEnv(base)).toThrow('MAIL_HOST is required');
  });

  it('rejects a Gmail sender with Resend', () => {
    expect(() =>
      validateEnv({
        ...production,
        ...resend,
        EMAIL_FROM: 'WebLaud <someone@gmail.com>',
      }),
    ).toThrow('EMAIL_FROM must be on a domain verified in Resend');
  });
});

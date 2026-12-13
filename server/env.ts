import fs from 'node:fs';
import crypto from 'node:crypto';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  databaseUrl: string;
}

export interface ValidatedEnvConfig {
  isProduction: boolean;
  isVercel: boolean;
  supabase: SupabaseConfig | null;
  smtp: SmtpConfig | null;
  sessionSecret: string;
  appUrl: string | null;
  cronSecret: string | null;
  /** Where server error alerts go. Defaults to SMTP_USER when that is an email address. */
  alertEmail: string | null;
  /** Public contact shown on the Privacy Policy page. Optional. */
  privacyContactEmail: string | null;
  pgSslCaCert: string | null;
  pgSslRejectUnauthorized: boolean;
  allowSimulatedOtp: boolean;
  seedDemoPassword: string | null;
  legacyTursoUrl: string | null;
  legacyTursoToken: string | null;
  legacyBlobToken: string | null;
}

let devFallbackSessionSecret: string | null = null;

function isPlaceholderSecret(val: string): boolean {
  const lower = val.toLowerCase();
  return (
    lower.includes('change-me') ||
    lower.includes('replace-with') ||
    lower.includes('your-') ||
    lower.includes('placeholder') ||
    lower === 'secret' ||
    lower === 'example'
  );
}

export function isProductionRuntime(envSource: NodeJS.ProcessEnv = process.env): boolean {
  return (
    envSource.NODE_ENV === 'production' ||
    envSource.VERCEL === '1' ||
    envSource.VERCEL_ENV === 'production' ||
    envSource.VERCEL_ENV === 'preview'
  );
}

export function resolvePgSslCaCert(envSource: NodeJS.ProcessEnv, errors: string[] = []): string | null {
  const rawInline = envSource.SUPABASE_DB_CA_CERT?.trim();
  if (rawInline) {
    const normalized = rawInline.replace(/\\n/g, '\n');
    if (normalized.includes('-----BEGIN CERTIFICATE-----')) {
      return normalized;
    }
    try {
      const decoded = Buffer.from(normalized, 'base64').toString('utf8');
      if (decoded.includes('-----BEGIN CERTIFICATE-----')) {
        return decoded;
      }
    } catch {
      // fall through to error
    }
    errors.push('SUPABASE_DB_CA_CERT must be a valid PEM certificate (or base64-encoded PEM).');
    return null;
  }

  const certPath = envSource.PGSSLROOTCERT?.trim();
  if (certPath) {
    if (!fs.existsSync(certPath)) {
      errors.push('PGSSLROOTCERT points to a file that does not exist.');
      return null;
    }
    const content = fs.readFileSync(certPath, 'utf8');
    if (!content.includes('-----BEGIN CERTIFICATE-----')) {
      errors.push('PGSSLROOTCERT does not contain a valid PEM certificate.');
      return null;
    }
    return content;
  }

  return null;
}

export function validateEnvironment(envSource: NodeJS.ProcessEnv = process.env): ValidatedEnvConfig {
  const isProduction = isProductionRuntime(envSource);
  const isVercel = envSource.VERCEL === '1';
  const errors: string[] = [];

  const supabaseUrl = envSource.SUPABASE_URL?.trim() || null;
  const supabaseAnonKey = envSource.SUPABASE_ANON_KEY?.trim() || null;
  const supabaseServiceRoleKey = envSource.SUPABASE_SERVICE_ROLE_KEY?.trim() || null;
  const supabaseDatabaseUrl = envSource.SUPABASE_DATABASE_URL?.trim() || null;

  const smtpHost = envSource.SMTP_HOST?.trim() || null;
  const smtpUser = envSource.SMTP_USER?.trim() || null;
  const smtpPass = envSource.SMTP_PASS?.trim() || null;
  const smtpFromRaw = envSource.SMTP_FROM?.trim() || null;
  const smtpPortRaw = envSource.SMTP_PORT?.trim() || '587';
  const rawSessionSecret = envSource.SESSION_SECRET?.trim() || null;
  const rawAppUrl = envSource.APP_URL?.trim() || null;
  const cronSecret = envSource.CRON_SECRET?.trim() || null;
  const rawSeedDemoPassword = envSource.SEED_DEMO_PASSWORD?.trim() || null;
  const pgSslCaCert = resolvePgSslCaCert(envSource, errors);
  const rawPgRejectUnauth = envSource.PG_SSL_REJECT_UNAUTHORIZED?.trim().toLowerCase();

  // 1. Supabase PostgreSQL, Storage & Auth Validation (Primary & ONLY Production DB)
  let supabase: SupabaseConfig | null = null;
  const hasAnySupabase = Boolean(
    supabaseUrl || supabaseAnonKey || supabaseServiceRoleKey || supabaseDatabaseUrl
  );

  if (isProduction) {
    if (!supabaseUrl) {
      errors.push('SUPABASE_URL is required in production.');
    } else {
      try {
        const parsed = new URL(supabaseUrl);
        if (parsed.protocol !== 'https:') {
          errors.push('SUPABASE_URL must use https:// in production.');
        }
      } catch {
        errors.push('SUPABASE_URL must be a valid URL.');
      }
    }
    if (!supabaseAnonKey) {
      errors.push('SUPABASE_ANON_KEY is required in production.');
    }
    if (!supabaseServiceRoleKey) {
      errors.push('SUPABASE_SERVICE_ROLE_KEY is required in production.');
    }
    if (!supabaseDatabaseUrl) {
      errors.push('SUPABASE_DATABASE_URL is required in production (local SQLite fallback is disabled).');
    } else {
      try {
        const parsed = new URL(supabaseDatabaseUrl);
        if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
          errors.push('SUPABASE_DATABASE_URL must use postgresql:// or postgres:// in production.');
        }
        const sslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
        const sslParam = parsed.searchParams.get('ssl')?.trim().toLowerCase();
        const useLibpqCompat = parsed.searchParams.get('uselibpqcompat')?.trim().toLowerCase();
        if (
          sslMode === 'disable' ||
          sslMode === 'allow' ||
          sslMode === 'prefer' ||
          sslMode === 'no-verify' ||
          sslParam === 'false' ||
          sslParam === '0' ||
          sslParam === 'no-verify' ||
          (useLibpqCompat === 'true' && (sslMode === 'require' || sslMode === 'verify-ca'))
        ) {
          errors.push(
            `SUPABASE_DATABASE_URL cannot disable TLS verification (sslmode=${sslMode ?? sslParam ?? 'uselibpqcompat'}) in production.`
          );
        }
      } catch {
        errors.push('SUPABASE_DATABASE_URL must be a valid PostgreSQL connection string.');
      }
    }
    if (rawPgRejectUnauth === 'false') {
      errors.push('PG_SSL_REJECT_UNAUTHORIZED=false is not permitted in production. Configure SUPABASE_DB_CA_CERT if a custom root CA is required.');
    }
  } else if (hasAnySupabase) {
    if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey || !supabaseDatabaseUrl) {
      errors.push(
        'When enabling Supabase in development, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_DATABASE_URL must all be set.'
      );
    } else {
      try {
        const u = new URL(supabaseUrl);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') {
          errors.push('SUPABASE_URL must use https:// or http://.');
        }
      } catch {
        errors.push('SUPABASE_URL must be a valid URL.');
      }
      try {
        const pgUrl = new URL(supabaseDatabaseUrl);
        if (pgUrl.protocol !== 'postgresql:' && pgUrl.protocol !== 'postgres:') {
          errors.push('SUPABASE_DATABASE_URL must use postgresql:// or postgres://.');
        }
      } catch {
        errors.push('SUPABASE_DATABASE_URL must be a valid PostgreSQL connection string.');
      }
    }
  }

  if (supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey && supabaseDatabaseUrl && errors.length === 0) {
    supabase = {
      url: supabaseUrl.replace(/\/+$/, ''),
      anonKey: supabaseAnonKey,
      serviceRoleKey: supabaseServiceRoleKey,
      databaseUrl: supabaseDatabaseUrl,
    };
  }

  // 2. SMTP Email Validation (Nodemailer: verification codes and notifications)
  const smtpPort = Number(smtpPortRaw);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    errors.push('SMTP_PORT must be a valid TCP port (1–65535).');
  }

  let smtp: SmtpConfig | null = null;
  if (isProduction) {
    if (!smtpHost) errors.push('SMTP_HOST is required in production.');
    if (!smtpUser) errors.push('SMTP_USER is required in production.');
    if (!smtpPass) errors.push('SMTP_PASS is required in production.');
    if (smtpHost && smtpUser && smtpPass && Number.isInteger(smtpPort)) {
      smtp = {
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        user: smtpUser,
        pass: smtpPass,
        from: smtpFromRaw || `PLMahanap <${smtpUser}>`,
      };
    }
  } else if (smtpHost || smtpUser || smtpPass) {
    if (!smtpHost || !smtpUser || !smtpPass) {
      errors.push('SMTP_HOST, SMTP_USER, and SMTP_PASS must all be set together when enabling SMTP.');
    } else if (Number.isInteger(smtpPort)) {
      smtp = {
        host: smtpHost,
        port: smtpPort,
        secure: smtpPort === 465,
        user: smtpUser,
        pass: smtpPass,
        from: smtpFromRaw || `PLMahanap <${smtpUser}>`,
      };
    }
  }

  // Gmail silently rewrites a From address that is not the signed-in account, so a stale
  // SMTP_FROM after changing SMTP_USER would still send as the old mailbox. Refuse that mismatch.
  if (smtp && /(^|\.)gmail\.com$/i.test(smtp.host)) {
    const fromAddress = (smtp.from.match(/<([^>]+)>\s*$/)?.[1] ?? smtp.from).trim().toLowerCase();
    if (fromAddress !== smtp.user.toLowerCase()) {
      errors.push('SMTP_FROM must use the same address as SMTP_USER when sending through Gmail.');
    }
  }

  // 3. Session, PIN & Cron Secret Validation
  let sessionSecret: string;
  if (isProduction) {
    if (!rawSessionSecret) {
      errors.push('SESSION_SECRET is required in production.');
      sessionSecret = '';
    } else if (rawSessionSecret.length < 32) {
      errors.push('SESSION_SECRET must be at least 32 characters in production.');
      sessionSecret = '';
    } else if (isPlaceholderSecret(rawSessionSecret)) {
      errors.push('SESSION_SECRET cannot use a placeholder value in production.');
      sessionSecret = '';
    } else {
      sessionSecret = rawSessionSecret;
    }

    if (!cronSecret) {
      errors.push('CRON_SECRET is required in production.');
    } else if (cronSecret.length < 24) {
      errors.push('CRON_SECRET must be at least 24 characters in production.');
    } else if (isPlaceholderSecret(cronSecret)) {
      errors.push('CRON_SECRET cannot use a placeholder value in production.');
    } else if (rawSessionSecret && cronSecret === rawSessionSecret) {
      errors.push('CRON_SECRET must be distinct from SESSION_SECRET.');
    }
  } else {
    if (rawSessionSecret && rawSessionSecret.length >= 16) {
      sessionSecret = rawSessionSecret;
    } else {
      if (!devFallbackSessionSecret) {
        devFallbackSessionSecret = crypto.randomBytes(32).toString('hex');
      }
      sessionSecret = devFallbackSessionSecret;
    }
  }

  // 4. APP_URL Validation
  let appUrl: string | null = null;
  if (isProduction) {
    if (!rawAppUrl) {
      errors.push('APP_URL is required in production.');
    } else {
      try {
        const parsed = new URL(rawAppUrl);
        const isLocalHttp =
          !isVercel &&
          parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
        if (parsed.protocol !== 'https:' && !isLocalHttp) {
          errors.push('APP_URL must be an https:// origin in production.');
        } else {
          appUrl = parsed.origin;
        }
      } catch {
        errors.push('APP_URL must be a valid canonical URL.');
      }
    }
  } else if (rawAppUrl) {
    try {
      const parsed = new URL(rawAppUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        errors.push('APP_URL must use http:// or https://.');
      } else {
        appUrl = parsed.origin;
      }
    } catch {
      errors.push('APP_URL must be a valid canonical URL.');
    }
  }

  // 5. Optional contact addresses
  const simpleEmail = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  const rawAlertEmail = envSource.ALERT_EMAIL?.trim() || null;
  if (rawAlertEmail && !simpleEmail.test(rawAlertEmail)) {
    errors.push('ALERT_EMAIL must be a single email address.');
  }
  const rawPrivacyContact = envSource.PRIVACY_CONTACT_EMAIL?.trim() || null;
  if (rawPrivacyContact && !simpleEmail.test(rawPrivacyContact)) {
    errors.push('PRIVACY_CONTACT_EMAIL must be a single email address.');
  }
  const alertEmail =
    rawAlertEmail && simpleEmail.test(rawAlertEmail)
      ? rawAlertEmail
      : smtp && simpleEmail.test(smtp.user)
        ? smtp.user
        : null;
  const privacyContactEmail = rawPrivacyContact && simpleEmail.test(rawPrivacyContact) ? rawPrivacyContact : null;

  if (errors.length > 0) {
    throw new Error(`Configuration error: ${errors.join(' ')}`);
  }

  return {
    isProduction,
    isVercel,
    supabase,
    smtp,
    sessionSecret,
    appUrl,
    cronSecret,
    alertEmail,
    privacyContactEmail,
    pgSslCaCert,
    pgSslRejectUnauthorized: isProduction ? true : rawPgRejectUnauth !== 'false',
    allowSimulatedOtp: !isProduction && envSource.ALLOW_SIMULATED_OTP !== 'false',
    seedDemoPassword: !isProduction ? rawSeedDemoPassword : null,
    legacyTursoUrl: envSource.TURSO_DATABASE_URL?.trim() || null,
    legacyTursoToken: envSource.TURSO_AUTH_TOKEN?.trim() || null,
    legacyBlobToken: envSource.BLOB_READ_WRITE_TOKEN?.trim() || null,
  };
}

let cachedValidatedEnv: ValidatedEnvConfig | null = null;

export function getEnv(): ValidatedEnvConfig {
  if (!cachedValidatedEnv) {
    cachedValidatedEnv = validateEnvironment(process.env);
  }
  return cachedValidatedEnv;
}

export function resetEnvCache(): void {
  cachedValidatedEnv = null;
}

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('requires a token of at least 12 characters', () => {
    expect(() => loadConfig({})).toThrow(/PRAXON_TOKEN/);
    expect(() => loadConfig({ PRAXON_TOKEN: 'corto' })).toThrow(/12 caracteres/);
  });
  it('requires the Anthropic key and the MyRAYPA details when real modes are used', () => {
    const base = { PRAXON_TOKEN: 'token-largo-123456' };
    expect(() => loadConfig({ ...base, MODEL_PROVIDER: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => loadConfig({ ...base, MYRAYPA_MODE: 'http' })).toThrow(/MYRAYPA_API_URL/);
    expect(() => loadConfig({ ...base, GITHUB_MODE: 'http' })).toThrow(/GITHUB_TOKEN/);
    expect(() => loadConfig({ ...base, VOICE_PROVIDER: 'elevenlabs' })).toThrow(/ELEVENLABS_API_KEY/);
    expect(() => loadConfig({ ...base, ELEVENLABS_OUTPUT_FORMAT: 'pcm_16000' })).toThrow(/mp3/);
    expect(loadConfig(base)).toMatchObject({ PORT: 8080, MODEL_PROVIDER: 'scripted', MYRAYPA_MODE: 'fake', VOICE_PROVIDER: 'none' });
  });
});

describe('config: admin console', () => {
  const base = { PRAXON_TOKEN: 'token-de-pruebas-1234' };
  it('uses TOTP by default and requires SMTP for the email factor', () => {
    expect(loadConfig(base).ADMIN_2FA).toBe('totp');
    expect(() => loadConfig({ ...base, ADMIN_2FA: 'email' })).toThrow(/EMAIL_SMTP/);
    expect(loadConfig({ ...base, ADMIN_2FA: 'email', EMAIL_SMTP: 'smtp.x.com', EMAIL_USER: 'u', EMAIL_PASS: 'p' })).toMatchObject({ EMAIL_SMTP_PORT: 587, EMAIL_SMTP_SECURE: false });
    expect(() => loadConfig({ ...base, ADMIN_ENCRYPTION_KEY: 'short' })).toThrow(/ADMIN_ENCRYPTION_KEY/);
  });
});

describe('config: PostgreSQL and Salesforce ticket', () => {
  const base = { PRAXON_TOKEN: 'token-de-pruebas-1234' };
  it('everything disabled by default', () => {
    const c = loadConfig(base);
    expect(c.DATABASE_URL).toBeUndefined();
    expect(c.SF_TICKET_PUBLIC_KEY).toBeUndefined();
    expect(c.DATABASE_SSL).toBe(true);
  });
  it('with a public key requires audience, issuer, org and origins', () => {
    expect(() => loadConfig({ ...base, SF_TICKET_PUBLIC_KEY: 'x' })).toThrow(/SF_TICKET_AUDIENCE[\s\S]*SF_TICKET_ISSUER[\s\S]*SF_ORG_ID[\s\S]*SF_ALLOWED_ORIGINS/);
    const c = loadConfig({ ...base, SF_TICKET_PUBLIC_KEY: 'a\\nb', SF_TICKET_AUDIENCE: 'p', SF_TICKET_ISSUER: 'i', SF_ORG_ID: 'o', SF_ALLOWED_ORIGINS: 'https://A.com, https://b.com' });
    expect(c.SF_TICKET_PUBLIC_KEY).toBe('a\nb');
    expect(c.SF_ALLOWED_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
  });
});

describe('config: Salesforce data', () => {
  const base = { PRAXON_TOKEN: 'token-de-pruebas-1234' };
  it('dev mode: only in development, only a sandbox, with the token and the user', () => {
    const dev = { ...base, SALESFORCE_MODE: 'dev', NODE_ENV: 'development', SF_DEV_ACCESS_TOKEN: 'tok', SF_DEV_INSTANCE_URL: 'https://raypa--dev4.sandbox.my.salesforce.com', SF_DEV_USER_ID: '005xx0000000001AAA' };
    expect(loadConfig(dev).SALESFORCE_MODE).toBe('dev');
    for (const env of [undefined, 'production', 'staging', '']) expect(() => loadConfig({ ...dev, NODE_ENV: env })).toThrow(/NODE_ENV/);
    for (const k of ['SF_DEV_ACCESS_TOKEN', 'SF_DEV_INSTANCE_URL', 'SF_DEV_USER_ID']) expect(() => loadConfig({ ...dev, [k]: '' })).toThrow(new RegExp(k));
    // never a production org, nor a look-alike host
    for (const url of ['https://raypa.my.salesforce.com', 'https://raypa.sandbox.my.salesforce.com.evil.example', 'http://raypa--dev4.sandbox.my.salesforce.com', 'https://login.salesforce.com']) {
      expect(() => loadConfig({ ...dev, SF_DEV_INSTANCE_URL: url })).toThrow(/sandbox/);
    }
    expect(() => loadConfig({ ...dev, SF_DEV_USER_ID: 'admin' })).toThrow(/SF_DEV_USER_ID/);
  });
  it('is off by default, allows fake data in development and refuses it in production', () => {
    expect(loadConfig(base).SALESFORCE_MODE).toBe('off');
    expect(loadConfig(base).CONVERSATION_RETENTION_DAYS).toBe(15);
    expect(loadConfig(base).MIGRATE_ON_START).toBe(true);
    expect(loadConfig({ ...base, MIGRATE_ON_START: 'false' }).MIGRATE_ON_START).toBe(false);
    expect(loadConfig({ ...base, SALESFORCE_MODE: 'fake', NODE_ENV: 'test' }).SALESFORCE_MODE).toBe('fake');
    expect(loadConfig({ ...base, SALESFORCE_MODE: 'fake', NODE_ENV: ' Development ' }).SALESFORCE_MODE).toBe('fake');
    // fail closed: anything that is not development/test refuses the sample data
    for (const env of [undefined, 'production', 'Production', 'prod', 'staging', '']) {
      expect(() => loadConfig({ ...base, SALESFORCE_MODE: 'fake', NODE_ENV: env })).toThrow(/NODE_ENV/);
    }
    expect(() => loadConfig({ ...base, SALESFORCE_MODE: 'otro' })).toThrow(/SALESFORCE_MODE/);
    // real Salesforce: OAuth per user needs its connected app, a key for the tokens, the database and the ticket key
    expect(() => loadConfig({ ...base, SALESFORCE_MODE: 'http' })).toThrow(/SF_OAUTH_CLIENT_ID/);
    const http = { ...base, SALESFORCE_MODE: 'http', SF_OAUTH_CLIENT_ID: 'cid', SF_OAUTH_CLIENT_SECRET: 's', SF_OAUTH_REDIRECT_URI: 'https://p.example/sf/oauth/callback', SF_TOKEN_ENCRYPTION_KEY: 'b'.repeat(64), DATABASE_URL: 'postgres://u:p@h/d', SF_TICKET_PUBLIC_KEY: 'pem', SF_TICKET_AUDIENCE: 'a', SF_TICKET_ISSUER: 'i', SF_ORG_ID: '00Dxx0000000001', SF_ALLOWED_ORIGINS: 'https://x.lightning.force.com' };
    expect(loadConfig(http).SALESFORCE_MODE).toBe('http');
    expect(() => loadConfig({ ...http, SF_OAUTH_REDIRECT_URI: 'http://p.example/cb' })).toThrow(/https/);
    expect(() => loadConfig({ ...http, SF_LOGIN_URL: 'https://login.evil.example' })).toThrow(/SF_LOGIN_URL/);
    expect(() => loadConfig({ ...http, ADMIN_ENCRYPTION_KEY: 'b'.repeat(64) })).toThrow(/distinta/);
  });
});

describe('config: knowledge base', () => {
  const base = { PRAXON_TOKEN: 'token-de-pruebas-1234', NODE_ENV: 'production' };
  it('is off by default and, when on, needs the database and an embeddings key', () => {
    expect(loadConfig(base).RAG_ENABLED).toBe(false);
    expect(() => loadConfig({ ...base, RAG_ENABLED: 'true' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, RAG_ENABLED: 'true', DATABASE_URL: 'postgres://u:p@h/db' })).toThrow(/OPENAI_API_KEY/);
    expect(loadConfig({ ...base, RAG_ENABLED: 'true', DATABASE_URL: 'postgres://u:p@h/db', OPENAI_API_KEY: 'sk-x' }).EMBEDDING_DIMENSIONS).toBe(1536);
  });
  it('the fake embeddings are not accepted in production', () => {
    expect(() => loadConfig({ ...base, RAG_ENABLED: 'true', DATABASE_URL: 'postgres://u:p@h/db', EMBEDDINGS_PROVIDER: 'fake' })).toThrow(/NODE_ENV/);
    expect(loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', NODE_ENV: 'test', RAG_ENABLED: 'true', DATABASE_URL: 'postgres://u:p@h/db', EMBEDDINGS_PROVIDER: 'fake' }).EMBEDDINGS_PROVIDER).toBe('fake');
  });
});

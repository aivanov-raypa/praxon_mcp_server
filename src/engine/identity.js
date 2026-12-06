import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * MyRAYPA user on whose behalf work is being done. Set once per message (server.js) and read by
 * the MyRAYPA HTTP client to send X-Assistant-User, without passing the user through every tool.
 * Without context (legacy token, automatic review) the client acts as the service user.
 */
const store = new AsyncLocalStorage();

export const runAsUser = (email, fn, { org = null } = {}) => store.run({ email: email ?? null, org }, fn);
export const currentUserEmail = () => store.getStore()?.email ?? null;
/** Salesforce org of the speaker (null for the other entry points). Audit uses it to stamp each event. */
export const currentOrg = () => store.getStore()?.org ?? null;

/**
 * "Owner" key for Praxon's own data (reminders, undo, continuity). With Salesforce it is `sf:org:user`,
 * so two orgs or two users never share data; otherwise the usual email (or user) is kept.
 * Works for both an identity and a session.
 */
export const ownerKey = (x) => (x?.org ? (x.key ?? `sf:${x.org}:${x.user}`) : (x?.email ?? x?.user ?? 'desconocido'));

/** The one criterion for "this connection is a Salesforce agent" (a signed ticket). Everything that treats them differently asks this. */
export const isSalesforceIdentity = (identity) => identity?.kind === 'salesforce';

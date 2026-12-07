import { randomInt } from 'node:crypto';
import qrcode from 'qrcode';
import { HttpError } from '../../http/helpers.js';
import { AdminAuthError } from '../auth.js';
import { MIN_PASSWORD_LENGTH } from '../../security/crypto.js';

/**
 * Administrators of the console (up to 10, enforced by the database):
 *   GET  /admin/api/admins                       who they are, whether they are locked, and the second factor in use
 *   POST /admin/api/admins/create { email, password? }   creates one. With no password, a strong one is generated. The password and
 *                                                the QR to enrol the authenticator app are returned ONCE: they are not stored in clear.
 *   POST /admin/api/admins/remove { email }      deletes one and closes their sessions (never yourself, never the last one)
 *   POST /admin/api/admins/unlock { email }      lifts a lockout
 *   POST /admin/api/me/password { current, next } changes the password of whoever is signed in
 * Each change is audited with who made it (`by`).
 */
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
export const MAX_ADMINS = 10;

const generatePassword = () => Array.from({ length: 20 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const email = (value) => {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!EMAIL.test(v)) throw new HttpError(400, 'El correo no es válido.');
  return v;
};
const authError = (err) => (err instanceof AdminAuthError ? new HttpError(err.status, err.message) : err);

export function adminRoutes({ auth, store, audit }) {
  return [
    {
      method: 'GET',
      path: '/admin/api/admins',
      async handler({ session }) {
        const admins = await store.list();
        return {
          secondFactor: auth.secondFactor,
          max: MAX_ADMINS,
          admins: admins.map((a) => ({ email: a.email, createdAt: a.created_at, locked: Boolean(a.locked_until && new Date(a.locked_until) > new Date()), you: a.email === session.email })),
        };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/admins/create',
      async handler({ session, body }) {
        const address = email(body.email);
        const generated = body.password === undefined || body.password === '';
        const password = generated ? generatePassword() : body.password;
        if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > 200) throw new HttpError(400, `La contraseña necesita al menos ${MIN_PASSWORD_LENGTH} caracteres.`);
        if (await store.getByEmail(address)) throw new HttpError(409, 'Ya existe un administrador con ese correo.');
        let out;
        try {
          out = await auth.createAdmin({ email: address, password, by: `admin:${session.email}` });
        } catch (err) {
          if (/at most/.test(String(err.message))) throw new HttpError(409, `Ya hay ${MAX_ADMINS} administradores: quita uno antes de añadir otro.`);
          if (err.code === '23505') throw new HttpError(409, 'Ya existe un administrador con ese correo.');
          throw authError(err);
        }
        return {
          email: out.email,
          ...(generated && { password }),
          secondFactor: auth.secondFactor,
          ...(out.otpauth && { secret: out.secret, qr: await qrcode.toDataURL(out.otpauth, { margin: 1, width: 224 }) }),
        };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/admins/remove',
      async handler({ session, body }) {
        const address = email(body.email);
        if (address === session.email) throw new HttpError(409, 'No puedes quitarte a ti mismo. Pídeselo a otro administrador.');
        const result = await store.removeKeepingOne(address);
        if (result === 'last') throw new HttpError(409, 'No se puede quitar al último administrador.');
        if (result === 'missing') throw new HttpError(404, 'Ese administrador no existe.');
        await audit.record({ event: 'admin_removed', admin: address, by: `admin:${session.email}` });
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/admins/unlock',
      async handler({ session, body }) {
        const address = email(body.email);
        if (!(await store.getByEmail(address))) throw new HttpError(404, 'Ese administrador no existe.');
        await store.unlock(address);
        await audit.record({ event: 'admin_unlocked', admin: address, by: `admin:${session.email}` });
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/me/password',
      async handler({ session, body, req }) {
        if (typeof body.current !== 'string' || typeof body.next !== 'string' || body.next.length > 200) throw new HttpError(400, 'Petición no válida.');
        try {
          await auth.changePassword({ email: session.email, current: body.current, next: body.next, keepToken: req.adminToken });
        } catch (err) {
          throw authError(err);
        }
        return { ok: true };
      },
    },
  ];
}

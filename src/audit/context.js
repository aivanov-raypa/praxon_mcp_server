import { currentOrg } from '../engine/identity.js';

/** Wraps an audit so that every event carries the org of whoever causes it (if the event does not already have it). */
export function withIdentityContext(audit) {
  return new Proxy(audit, {
    get(target, prop) {
      if (prop === 'record') {
        return (event) => {
          const org = event.org === undefined ? currentOrg() : null;
          return target.record(org ? { ...event, org } : event);
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

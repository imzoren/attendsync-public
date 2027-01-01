import { sign } from '../src/core.js';
import { resolveGuardianRegistrationToken } from '../src/guardian.js';

const mkEnv = (dedicated) => ({
  SESSION_SECRET: 'session-fallback-secret',
  GUARDIAN_REGISTRATION_SECRET: dedicated,
  DB: {
    prepare() {
      return { bind() { return { async first() { return {
        id: 1, student_id: 11, student_code: 'STU-2026-000011',
        first_name: 'Pilot', middle_name: null, last_name: 'Fixture',
        grade: '7', section: 'A', student_status: 'Active',
        expires_at: '2999-01-01 00:00:00', used_at: null, revoked_at: null,
      }; } }; } };
    },
  },
});

const dedicatedToken = `1.${await sign('guardian-registration:1', 'dedicated-secret')}`;
const legacyToken    = `1.${await sign('guardian-registration:1', 'session-fallback-secret')}`;

const dedicatedEnv = mkEnv('dedicated-secret');
const fallbackEnv  = mkEnv(undefined); // current production configuration

const a = await resolveGuardianRegistrationToken(dedicatedEnv, dedicatedToken);
const b = await resolveGuardianRegistrationToken(dedicatedEnv, legacyToken);
const c = await resolveGuardianRegistrationToken(fallbackEnv,  legacyToken);
const d = await resolveGuardianRegistrationToken(fallbackEnv,  dedicatedToken);

console.log('dedicated configured | dedicated token ->', a.ok);
console.log('dedicated configured | legacy token    ->', b.error);
console.log('fallback only        | legacy token    ->', c.ok);
console.log('fallback only        | dedicated token ->', d.error);

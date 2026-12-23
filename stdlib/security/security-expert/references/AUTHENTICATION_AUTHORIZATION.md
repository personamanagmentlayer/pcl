# Authentication and Authorisation Essentials

Reference material for the `security-expert` skill. See [SKILL.md](../SKILL.md).

This file covers what every application team needs when it handles credentials
itself: password storage and policy, passkeys, brute-force and enumeration
defence, session cookies, and the authorisation check. Protocols (OAuth 2.1,
OIDC, DPoP), token design, authorisation models (RBAC/ABAC/ReBAC) and
multi-tenancy are out of scope here; follow RFC 9700 (OAuth 2.0 Security BCP)
and OpenID Connect Core for those. Before building any
of this, ask whether a vetted identity provider should own it instead.

| Baseline (2026-10)                 | Version                                                            |
| ---------------------------------- | ------------------------------------------------------------------ |
| NIST SP 800-63B                    | Revision 4 (final 2025)                                            |
| OWASP Password Storage Cheat Sheet | current (argon2id m=19 MiB, t=2, p=1 minimum)                      |
| ASVS                               | 5.0.0 — V6 Authentication, V7 Session Management, V8 Authorization |
| OWASP Top 10                       | A07:2025 Authentication Failures, A01:2025 Broken Access Control   |

## Password Policy (NIST SP 800-63B-4)

| Rule                      | Requirement                                                                                          | Why                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Minimum length            | **15** characters when the password is the only factor; **8** when used with MFA                     | Length dominates guessing resistance            |
| Maximum length            | Accept at least 64 characters                                                                        | Passphrases and password managers               |
| Composition rules         | **None** ("one upper, one digit, one symbol")                                                        | They produce `Password1!` and no real entropy   |
| Periodic rotation         | **None**; force change only on evidence of compromise                                                | Forced rotation yields predictable increments   |
| Blocklist                 | Compare the **whole** password against common, expected (service name, username) and breached values | Stops the passwords attackers try first         |
| Character set             | Accept all printable ASCII, space and Unicode; normalise Unicode (NFC) before hashing                | Users should not be punished for strong choices |
| Hints, security questions | Not allowed                                                                                          | Knowledge-based recovery is guessable           |
| Paste and managers        | Allow                                                                                                | Managers produce the best passwords             |

At AAL2, a phishing-resistant authenticator option must be offered; at AAL3,
phishing-resistant, non-exportable keys are required. Synced passkeys are
recognised as syncable authenticators.

## Password Storage

Use **argon2id**. The OWASP minimum is m=19456 KiB (19 MiB), t=2, p=1; the cheat
sheet lists equivalent trade-offs (for example m=47104, t=1, p=1). Benchmark on
production hardware and raise memory while login latency stays acceptable.

| Algorithm          | When                 | Parameters (OWASP)                                                       |
| ------------------ | -------------------- | ------------------------------------------------------------------------ |
| argon2id           | Default              | m=19 MiB, t=2, p=1 minimum                                               |
| scrypt             | argon2id unavailable | N=2^17, r=8, p=1                                                         |
| bcrypt             | Legacy systems only  | cost ≥ 10; inputs over 72 bytes are truncated, so cap length at 72 bytes |
| PBKDF2-HMAC-SHA256 | FIPS-140 required    | 600,000 iterations                                                       |

```ts
// Node: argon2 (node-argon2)
import argon2 from 'argon2';

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password.normalize('NFC'), ARGON2_OPTIONS); // salt + params encoded in the hash
}

export async function verifyAndUpgrade(
  storedHash: string,
  password: string,
  save: (newHash: string) => Promise<void>
): Promise<boolean> {
  const candidate = password.normalize('NFC');
  if (!(await argon2.verify(storedHash, candidate))) return false;
  if (argon2.needsRehash(storedHash, ARGON2_OPTIONS))
    await save(await hashPassword(password));
  return true;
}
```

```python
# Python: argon2-cffi
import unicodedata
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

ph = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1)  # argon2id by default

def hash_password(password: str) -> str:
    return ph.hash(unicodedata.normalize("NFC", password))

def verify_and_upgrade(stored: str, password: str, save) -> bool:
    candidate = unicodedata.normalize("NFC", password)
    try:
        ph.verify(stored, candidate)
    except (VerificationError, InvalidHashError):
        return False  # fail closed on mismatch *and* on a corrupt hash
    if ph.check_needs_rehash(stored):
        save(ph.hash(candidate))
    return True
```

**Migrating legacy hashes.** Do not wait for users to log in: wrap the old hash
(`argon2id(legacy_md5)`) for every row now, mark the scheme, and replace it with
a direct argon2id hash on the next successful login.

**Breached-password check.** Use the k-anonymity range API of Have I Been Pwned
(send only the first five hex characters of the SHA-1 of the candidate), or a
local copy of the corpus for offline environments. Check at registration and at
password change.

## Passkeys and MFA

Passkeys (WebAuthn discoverable credentials) are phishing-resistant because the
browser binds the signature to the origin. Use a maintained library
(SimpleWebAuthn for Node, `py_webauthn` for Python) and get these right:

- **Challenges are random, server-generated and single-use**, stored server-side and deleted on first read.
- **Verify origin and RP ID** exactly; list every legitimate origin explicitly.
- **Require user verification** for passwordless login (the passkey replaces password _and_ second factor).
- **Store the credential ID, public key, counter and transports**; let users register several and name them.
- **Recovery is the weak point.** Offer a second passkey or a recovery path at least as strong as login, never SMS-only or email-only for privileged accounts.

```ts
// Node: SimpleWebAuthn (v13+ API) — finishing an authentication ceremony
import {
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';

export async function finishPasskeyLogin(
  sessionId: string,
  response: AuthenticationResponseJSON
): Promise<string | null> {
  const expectedChallenge = await store.takeChallenge(sessionId); // single use
  const credential: (WebAuthnCredential & { userId: string }) | null =
    await store.credential(response.id);
  if (!expectedChallenge || !credential) return null;
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse(
      {
        response,
        expectedChallenge,
        expectedOrigin: 'https://app.example.com',
        expectedRPID: 'example.com',
        credential, // { id, publicKey, counter, transports } stored at registration
        requireUserVerification: true,
      }
    );
    if (!verified) return null;
    await store.updateCounter(credential.id, authenticationInfo.newCounter);
    return credential.userId;
  } catch {
    return null; // the library throws on any mismatch: fail closed
  }
}
```

| Factor                            | Phishing-resistant          | Use                                                      |
| --------------------------------- | --------------------------- | -------------------------------------------------------- |
| Passkey / security key (WebAuthn) | Yes                         | Default for all users; mandatory for administrators      |
| TOTP app                          | No (code can be relayed)    | Acceptable second factor where passkeys are not possible |
| Push approval                     | No (fatigue attacks)        | Only with number matching                                |
| SMS / voice OTP                   | No (SIM swap, interception) | Recovery of last resort, never for privileged accounts   |

## Brute Force and Enumeration

- **Throttle per account and per source**, with exponential back-off rather than permanent lockout (which becomes a denial-of-service lever). NIST SP 800-63B-4 requires disabling the authenticator after at most 100 consecutive failures; lower limits are allowed.
- **One generic message** for "unknown user" and "wrong password", and equalise timing by verifying against a dummy hash when the user does not exist.
- **Registration and reset must not reveal existence** either: "If an account exists, we have sent an email."
- **Detect credential stuffing** by failure ratio across many accounts from a source, not just per account; add bot friction (proof-of-work or a challenge) only when signals fire.

```python
# Equal-time failure for unknown users
DUMMY_HASH = ph.hash("dummy-password-for-timing")

def authenticate(email: str, password: str) -> User | None:
    user = users.find_by_email(email.casefold())
    stored = user.password_hash if user else DUMMY_HASH
    ok = verify_and_upgrade(stored, password, lambda h: users.set_hash(user.id, h) if user else None)
    return user if ok and user else None
```

## Session Cookies

```ts
// express-session: server-side session, rotated on login, killed on logout
app.use(
  session({
    name: '__Host-sid', // __Host-: Secure, Path=/, no Domain → bound to this host
    secret: process.env.SESSION_SECRET!,
    store: redisStore, // server-side, so logout and revocation are immediate
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 8 * 60 * 60 * 1000,
    },
  })
);

app.post('/login', async (req, res, next) => {
  const user = await authenticate(req.body.email, req.body.password);
  if (!user) return res.status(401).json({ title: 'Invalid credentials' });
  req.session.regenerate((err) => {
    // prevents session fixation
    if (err) return next(err);
    req.session.userId = user.id;
    req.session.authTime = Date.now(); // for step-up on sensitive actions
    req.session.save((saveErr) =>
      saveErr ? next(saveErr) : res.sendStatus(204)
    );
  });
});

app.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('__Host-sid', {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
    });
    res.sendStatus(204);
  });
});
```

Require re-authentication (or a fresh passkey assertion) before changing email,
password, MFA settings or payout details, and invalidate all other sessions when
the password or MFA configuration changes.

## The Authorisation Check

Three rules cover most of A01:

1. **Deny by default** — a route without an explicit policy rejects.
2. **Check at the object** — scope the query by owner or tenant so another
   user's row cannot be returned.
3. **Centralise the decision** — one function or policy engine returns allow or
   deny with a reason; handlers never compare roles inline.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: str

def authorise(user, action: str, resource) -> Decision:
    if action not in ROLE_PERMISSIONS.get(user.role, frozenset()):
        return Decision(False, f"role {user.role} lacks {action}")
    if resource.tenant_id != user.tenant_id:
        return Decision(False, "cross-tenant")
    return Decision(True, "ok")
```

Log every denial with actor, action, resource and reason (A09), and test every
resource type with a second account (A01). RBAC/ABAC/ReBAC selection, policy
engines (OPA, Cedar, OpenFGA) are covered by the OWASP Authorization Cheat
Sheet. Two essentials: validate a JWT's signature against an algorithm
allowlist (never `none`, never the `alg` the token claims) and check `iss`,
`aud`, `exp` and `nbf`; and push tenant scoping into the query or database
row-level security so a forgotten check returns nothing rather than another
tenant's rows.

## ASVS 5.0 Pointers

| Topic                                                      | Chapter                                 |
| ---------------------------------------------------------- | --------------------------------------- |
| Passwords, MFA, passkeys, recovery, enumeration            | V6 Authentication                       |
| Session creation, rotation, termination, cookie attributes | V7 Session Management (cookies also V3) |
| Object- and function-level checks                          | V8 Authorization                        |
| JWT and other self-contained tokens                        | V9 Self-contained Tokens                |
| OAuth clients, resource servers, OIDC                      | V10 OAuth and OIDC                      |

## Sources

- [NIST SP 800-63B-4 Authentication and Authenticator Management](https://pages.nist.gov/800-63-4/sp800-63b.html)
- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [W3C Web Authentication](https://www.w3.org/TR/webauthn/)
- [Have I Been Pwned: Pwned Passwords range API](https://haveibeenpwned.com/API/v3#PwnedPasswords)

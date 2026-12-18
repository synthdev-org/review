# Admin SSO guide

This guide is for the person who runs review. It shows how to let people sign in to the Admin UI with your company identity provider (IdP), such as Authentik, Okta, Entra ID or Google Workspace. Any OpenID Connect (OIDC) provider works. Local username and password sign-in keeps working at all times.

The design is in [`spec-admin-sso.md`](../specs/spec-admin-sso.md). The reason the client secret is stored in the database is in [ADR-0015](../adr/0015-oidc-client-secret-encrypted-in-postgres.md).

## What you set up and where

| What | Where |
| --- | --- |
| Encryption key, public base URL, private-network switch | Environment variables (Compose `.env`, or Helm values) |
| Issuer, client ID, client secret, scopes, allowed email domain, on/off | Admin UI, **SSO** page (`/sso`) |
| Invitations | Admin UI, **Users** page, **Invite** (`/users/invite`) |

Only an Admin can open the SSO page, send invitations or edit user emails. A Viewer gets a permission error.

## 1. Set the operator settings

Set these once, then restart the Admin API.

1. **Encryption key.** Make a key and keep a copy in your secret store:

   ```sh
   openssl rand -base64 32
   ```

   Set it as `REVIEW_ADMIN_API_OIDC_ENCRYPTION_KEY` (Helm: `adminApi.oidc.encryptionKey`). review uses it to encrypt the client secret before it writes the secret to Postgres. If the key is missing, the SSO page says that SSO is unavailable, and local sign-in still works. If the key is set but is not base64 of 32 bytes, the Admin API refuses to start.
2. **Public base URL.** Set `REVIEW_ADMIN_API_PUBLIC_BASE_URL` (Helm: `adminApi.oidc.publicBaseUrl`) to the public origin of the Admin UI, for example `https://review.example.com`. Use no path and no trailing slash. review builds the redirect URI from it.
3. **Private network (optional).** If your IdP runs on a private network, set `REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK=true` (Helm: `adminApi.oidc.allowPrivateNetwork`). See [Private-network IdPs](#private-network-idps).

## 2. Register review with your IdP

In your IdP, create an OIDC application (a "confidential" client with a client secret) and set its redirect URI to:

```
<public base URL>/api/v1/auth/oidc/callback
```

The SSO page shows this exact value, read-only, with a Copy button. Copy it from there. Note the issuer URL, the client ID and the client secret.

review asks for the scopes `openid profile email` by default. The IdP must send the user's email and must mark it as verified (`email_verified` is `true`). See [The verified-email rule](#the-verified-email-rule).

## 3. Connect the IdP in the Admin UI

1. Sign in as an Admin and open **SSO**.
2. Enter the issuer URL, the client ID and the client secret. The secret is write-only: after you save it, the page shows "Secret saved" and never shows the value again. To keep the stored secret, leave the field blank on later saves. To change it, use **Replace**.
3. Choose **Test connection** (see [What Test connection checks](#what-test-connection-checks)).
4. Turn on **Enabled** and choose **Save**. Before it writes anything, review fetches the issuer's discovery document. If that fails, nothing is saved.

Once SSO is saved, enabled and valid, the login page shows **Sign in with SSO**. Until then the button is hidden and `/api/v1/auth/oidc/login` returns 404.

If you change the issuer URL later, people who already signed in are no longer recognised, because review keys each identity by issuer and IdP account id. The page warns you before you save. They must be linked again.

## 4. Decide who may sign in

Nobody gets in by guessing. A person who signs in by SSO needs one of these:

- **An invitation.** An Admin invites an email address with a role (Viewer or Admin). The person signs in with that email and gets that role. An invitation works even when the email is outside the allowed domain, so it suits contractors. It lasts 7 days. It also stops working if the Admin who sent it is deactivated or is no longer an Admin.
- **The allowed email domain.** Set one domain, for example `example.com`, on the SSO page. Anyone with a verified address at exactly that domain can register themselves as a **Viewer**. Subdomains do not match (`a@sub.example.com` is refused). Promotion to Admin is always a manual step on the Users page. Public mail domains such as `gmail.com` are refused when you save.
- **An existing linked account.** See [Linking existing users](#linking-existing-users).

An empty allowed domain means invitation-only. It never means "everyone".

A person with a verified identity but no invitation and no matching domain lands on the login page with "You are not invited yet. Ask an admin to invite your email address." Nothing is created.

### Invitations

1. Open **Users**, then **Invite** (`/users/invite`).
2. Enter the email and the role, then send. review does not send any email. Tell the person to open the login page and choose **Sign in with SSO**.
3. The Users page lists each invitation with its status: pending, accepted, revoked or expired. You can revoke a pending one.

Inviting an email that already has a pending invitation replaces the earlier one, so this is how you change a role before it is used. Inviting an email that belongs to an active user is refused.

## Linking existing users

People who already have a local account are not linked by user name. Link them by email:

1. Open **Users** and edit the user. Set the user's **email** (unique, not case-sensitive).
2. When that person signs in by SSO with the same verified email, review links the SSO identity to the existing account. The role and history stay the same, and the audit log records `oidc_identity_linked`.

A local user with no email is never linked and never touched by anyone else's sign-in.

After the link, the person is recognised by the IdP's account id, not by email. A changed email or user name at the IdP does not matter. If a different IdP account arrives with the email of an already-linked user, sign-in is refused and nothing is linked.

SSO never reactivates a deactivated user. People created by SSO have no password and cannot use the password form.

## The verified-email rule

review registers or links a person only when the IdP says `email_verified` is exactly `true`. If the claim is false or absent, sign-in fails with the general "Sign-in didn't complete" message.

Treat your IdP as trusted for email addresses:

- Use an IdP that checks email ownership. Do not allow people to set an unverified address themselves.
- **Mailbox reuse.** Linking is by email. If a mailbox is given to a new person (for example after a leaver's address is reassigned), that person gets the old person's linked account when they sign in. Before you reassign a mailbox, deactivate the old user on the Users page, or clear their email.

## Private-network IdPs

By default, review reaches the IdP only through a guard that allows `https` and refuses loopback, link-local, private and metadata addresses. A self-hosted IdP on a private network (a common Authentik setup) needs `REVIEW_ADMIN_API_OIDC_ALLOW_PRIVATE_NETWORK=true`.

This is a setting for the whole instance, not for one IdP. When it is on, an Admin who can save SSO settings can point review at any private HTTPS address that the Admin API pod or container can reach. Turn it on only if you accept that. Plain `http` is refused even then, and the metadata address range stays blocked.

## What Test connection checks

**Test connection** fetches the discovery document and then the JWKS (the signing keys) with the same guard and the same 10-second timeout as a real sign-in. It reports success, or the failing step (`discovery` or `jwks`) with one reason:

| Reason | Meaning |
| --- | --- |
| `unreachable` | The host did not answer, or refused the connection. |
| `blocked` | The address is private or otherwise refused by the guard. See [Private-network IdPs](#private-network-idps). |
| `malformed` | The response is not a valid discovery document or key set. |
| `issuer_mismatch` | The `issuer` in the discovery document is not the URL you entered. |
| `timeout` | No answer within 10 seconds. |

It does not sign anyone in. It cannot prove that the client ID, the client secret or the redirect URI are right, or that the IdP sends `email_verified`. Only a real sign-in proves those. After you save, sign in once with SSO from a private window. Keep your local session open until it works.

Test connection allows 5 requests a minute for each Admin.

## The encryption key

- review encrypts the client secret with AES-256-GCM before it goes to Postgres. No API response, log, trace or audit entry holds the secret or its ciphertext.
- Anyone who has both the database and the key can read the secret. Keep the key in your secret store, not in the same backup as the database.
- **If you lose the key:** the stored secret cannot be decrypted, and SSO sign-in stops working. You lose no user data. Set a new key, restart the Admin API, open the SSO page and enter the client secret again.
- **If you change the key:** treat it as a loss. Enter the client secret again after the restart.

## Retired environment variables

Earlier versions read the IdP from environment variables. These are now ignored:

`REVIEW_ADMIN_API_OIDC_PROVIDER`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI`, `_ISSUER`, `_AUTHENTIK_BASE_URL`, `_AUTHENTIK_APP_SLUG`, `_SCOPES` and `_USERNAME_CLAIM`.

The Admin API logs one warning at start-up if any is set (the warning names no value). They are not migrated. To upgrade:

1. Remove them from `.env` or from your Helm values (`adminApi.oidc.provider`, `clientId`, `redirectUri`, `issuer`, `authentik.*`, `scopes`, `usernameClaim`, `clientSecret`). Helm ignores keys the chart no longer reads, but remove them anyway.
2. Add the three operator settings above.
3. Enter the IdP on the SSO page.
4. The old method matched the `preferred_username` claim to the local user name. The new method does not. Set each existing user's email so they link on first sign-in.

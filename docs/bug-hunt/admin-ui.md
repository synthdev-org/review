# Admin UI bug hunt

Method: Playwright Firefox against http://localhost:8001 (scripts were throwaway, in /tmp/bh).

## Coverage log

- Iteration 1: login screen (empty fields, wrong password, unknown user, rate limit, protected-route redirect `/users` -> `/login`). Not yet covered: successful login, logout, session expiry, Dashboard, Users, Config, Model routing, Memory queue, back/forward, keyboard nav, narrow viewport. Note: after the rate limit trips (5 attempts / 15 min) the bootstrap admin cannot sign in from this IP until the window passes; avoid more than 4 login attempts per run.

- Iteration 2: successful login, Dashboard/Users/Config/Model routing/Memory queue direct loads (all render, no console errors), Users create validation. Not yet: logout, session expiry, back/forward, keyboard nav, narrow viewport, Config/Model routing/Memory writes. Throwaway users were deactivated (the UI and API have no delete, so they remain as DEACTIVATED rows: bhtest1, a blank-name user, BHTEST1, `bh test<b>x</b>`, bhtest2).

- Iteration 3: logout (redirects to /login, back button and direct /dashboard stay on /login), back/forward between screens, 320px viewport on all five screens (no horizontal overflow), skip link and Tab order on Config, Model routing writes (whitespace name keeps Save disabled; long name; bad org UUID). No console errors. Not yet: session expiry, Config writes, Memory queue actions, Users role change/deactivate edge cases.

- Iteration 4: Config provider form validation, Memory queue (empty, nothing to act on), Users deactivate (self, other, live session of a deactivated user), viewer role on all screens and direct API writes (all 403). Throwaway users deactivated: bhadm3, bhadm4, bhview5. Not yet: session expiry by timeout, Memory queue actions (no entries exist), Config save of the platform setting.

- Iteration 5: Dashboard (empty states render, no console errors; only the expected 401 on /auth/session before login) and Config platform setting save for both keys (`memory_suppression_enabled`, `findings_severity_threshold`): PUT returns 200, a success notice shows and the saved value is listed. No new bug found. Note: saving wrote the platform defaults (`{"enabled":true}`, `{"threshold":"medium"}`). Not yet: session expiry by timeout, Memory queue actions (no entries), Config org/repo/team scopes (no orgs connected).

- Iteration 6: session expiry (cookie removed, then nav click) recorded as bug 9. Cookies: session is HttpOnly, SameSite=Lax, not Secure (expected over http localhost). Not yet: Memory queue actions (no entries), Config org scopes (no orgs).

- Iteration 7: keyboard nav (skip link, then nav links in DOM order, visible focus on each), `aria-current` on the active nav link (correct on all five screens), page titles (bug 10), unknown route redirect. Not yet: Memory queue actions (no entries), Config org scopes (no orgs).
- Iteration 8: error and loading states of all five screens with API 500 and aborted requests (clear message plus Retry on each, no console errors, loading text shows) and the session check failing (bug 11). Not yet: Memory queue actions (no entries), Config org scopes (no orgs).
- Iteration 9: Users create password edge cases: 1-char password (blocked by native minLength 12, no request), 1000-char password (201), duplicate username (409 with clear message), double-click submit (one POST only). No new bug (the stale success notice above the 409 error is bug 4). Throwaway users bhpw2, bhpw3 deactivated. Not yet: Memory queue actions (no entries), Config org scopes (no orgs).
- Iteration 10: signed-in visit to /login (redirects to /dashboard), `?next=`/`redirect=` open-redirect params (ignored, lands on /dashboard), trailing-slash routes (bug 12), query string with markup (harmless), unknown /api path (JSON 404). Not yet: Memory queue actions (no entries), Config org scopes (no orgs).
- Iteration 11: two tabs on one session (log out in tab A, submit Users create in tab B: POST 401 then silent redirect to /login, same as bug 9), long usernames (120 chars). Found bug 13. Throwaway users bhlongw..., bhtab (not created) - bhlong user deactivated. Not yet: Memory queue actions (no entries), Config org scopes (no orgs).
- Iteration 12: usernames with surrounding spaces, U+202E bidi override and U+200B zero-width space (bug 14). Throwaway users bhws1-3 deactivated. Not yet: Memory queue actions (no entries), Config org scopes (no orgs).
- Iteration 13: login with oversize username (5000 chars in Firefox; 255/300/1000 via curl: bug 15), 100000-char password (401, fine), NUL in username (401). Not yet: Memory queue actions, Config org scopes (need seeded data).
- Iteration 14: API hardening seen from a signed-in Firefox page: POST without CSRF token (403), text/plain body (403), malformed JSON (422), wrong method (405), plus the Model routing form controls and labels. All correct, no new bug. Not yet: Memory queue actions, Config org scopes (need seeded data).
- Iteration 15: dark colour scheme + reduced motion on all five screens (no console errors; only /users overflows, bug 13), response headers, framing from another origin. Found bug 16. Not yet: Memory queue actions, Config org scopes (need seeded data).
- Iteration 16: form control attributes (autocomplete, labels, maxlength) on all five screens via DOM dump in Firefox. Found bug 17. All controls have labels. Not yet: Memory queue actions, Config org scopes (need seeded data).
- Iteration 17: PATCH /users/{id}/deactivate with non-UUID, all-zero UUID, blank, 300-char and encoded-slash ids from a signed-in Firefox page: clean 404/405 JSON, no 500. No new bug. Not yet: Memory queue actions, Config org scopes (need seeded data).
- Iteration 18: Memory queue API with bad query params and ids (limit 0/201/abc, negative offset, bad ids, bulk bodies) from a signed-in Firefox page: clean 422/400 except a huge offset (bug 18). Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).
- Iteration 19: Model routing PUT/GET with NUL byte, 100000-char model name, 5000-char stage, NUL and 100000-char org_id, from a signed-in Firefox page. Only new detail is the NUL variant of bug 5 (added there); a 100000-char `org_id` query gets a bare 400 "Invalid HTTP request received." from the server (not recorded). Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).
- Iteration 20: Config PUT with bad scopes (bogus, `org:`, non-UUID, NUL, wrong case, extra segment), bad keys (5000 chars, NUL) and bad values (null, list, string, empty, wrong types), plus GET /api/v1/stats, from a signed-in Firefox page. All clean 400/422 except an unknown org UUID (bug 19) and lax value coercion (bug 20). Not yet: Memory queue actions on real entries, real Config org scopes (need seeded data).
- Iteration 21: Users create API with bad role (superuser, null), non-string username, NUL in username/password, extra fields, list with negative limit and huge offset. Found bug 21 (NUL in username gives 500). Extra fields are ignored, NUL in password accepted. Throwaway users bh21d, bh21e deactivated. Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).
- Iteration 22: lone-surrogate JSON strings in login and user create (username and password): 500 (bug 22). No users were created. Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).
- Iteration 23: unauthenticated URL probing (encoded traversal, NUL, bad UTF-8, missing assets, /docs, /openapi.json, /healthz) via curl and Firefox. Found bugs 23 and 24; traversal is safely blocked. Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).
- Iteration 24: oversize (100 KB, 1 MB, 20 MB) and deeply nested JSON bodies on unauthenticated login from Firefox. Found bug 25 (no body size limit); nesting is rejected cleanly.
- Iteration 25: CORS preflight from a foreign origin (405, no CORS headers) and session replay after logout (old cookie gets 401 on /auth/session and /users, so logout invalidates server-side). No new bug. Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).
- Iteration 26: login with wrong-typed JSON bodies (array, number, non-string fields, nulls, empty object) from Firefox: all clean 422 JSON. No new bug. Not yet: Memory queue actions on real entries, Config org scopes (need seeded data).

## Confirmed bugs

### 1. Keyboard focus is lost after a failed login

- Steps: open `/login`, type `admin` and a wrong password, press Enter in the password field.
- Expected: focus returns to a form control (or the error), so a keyboard user can retype.
- Actual: `document.activeElement` is `BODY` once the error shows (reproduced twice). Keyboard users must tab from the page start. The same happens on the 429 message.
- Evidence: `docs/bug-hunt/login-focus-lost.png`; probe `document.activeElement.tagName === "BODY"`.
- Suspected source: `apps/admin_api/frontend/src/screens/Login.tsx` — inputs and button get `disabled={submitting}`, and a disabled focused element drops focus. Use `readOnly` / `aria-disabled`, or refocus after the error.

### 2. Whitespace-only username creates a user with an invisible name

- Steps: `/users`, username `   ` (3 spaces), password 12+ chars, Create user.
- Expected: rejected (trimmed username is empty).
- Actual: 201, "User created." and a row with a blank username appears. Cannot be told apart from other rows. Reproduced.
- Evidence: Users table row `"\tVIEWER\tACTIVE\tDeactivate"`.
- Suspected source: `apps/admin_api/user_routes.py` `_CreateUserRequest.username: str` has no strip/min_length; `Users.tsx` only uses `required`.

### 3. 300-character username returns HTTP 500

- Steps: `/users`, username `a` x 300, valid password, Create user.
- Expected: a 422/400 validation message.
- Actual: `POST /api/v1/users` -> 500, UI shows "request failed with status 500". Reproduced once.
- Suspected source: `_CreateUserRequest.username` has no `max_length`; the DB column length overflow surfaces as an unhandled error.

### 4. Stale success notice stays above a new error

- Steps: create user `bhtest1` (success), submit the same username again (needs a success in the same page session first).
- Expected: the old "User bhtest1 created." notice clears when a new submit fails.
- Actual: the old success notice stays and the 409 "already exists" error shows under it, so the page says both. Same after the 500 above. Reproduced.
- Evidence: `docs/bug-hunt/users-stale-notice.png`.
- Suspected source: `Users.tsx` create handler does not call `dismiss()` before submitting.

### 5. Model routing leaks a raw SQL/driver error to the user

- Steps: log in, `/model-routing`, enter a 1000-character model name, Save routing.
- Expected: a short validation message (name too long).
- Actual: `PUT /api/v1/model-routing/intent_summary` -> 400 with `{"detail":"(sqlalchemy.dialects.postgresql.asyncpg.Error) <class 'asyncpg.exceptions.StringDataRightTruncationError'>: value too long for type character varying(255) [SQL: INSERT INTO model_routing_config (id, org_id, stage, model_name) VALUES ($1 ...` and the page prints it in full. Reproduced. Leaks table and column names.
- Suspected source: `apps/admin_api/model_routing_routes.py` PUT handler passes the exception text to `detail`; no `max_length` on the model name request field.
- Also (iteration 19): a model name containing a NUL byte (`"a\u0000b"`) returns 400 with `asyncpg CharacterNotInRepertoireError ... [SQL: INSERT INTO model_routing_config ...]`; same cause (exception text echoed, no input validation).

### 6. Invalid Org id in the filter shows "fallback_on_error" rows with no error

- Steps: `/model-routing`, type `not-a-uuid` in "Org id (optional)" filter.
- Expected: an inline validation error, or no query.
- Actual: the table re-renders with every Source changed from `static_default` to `fallback_on_error`, as if the data were valid. Reproduced. Also the earlier "badly formed hexadecimal UUID string" error from a failed Save (bad Org id in the form, 400) stays on the page above this table (same stale-notice pattern as bug 4).
- Suspected source: `ModelRoutingScreen` filter handler (`ModelRouting.tsx`) and the GET route, which swallow the UUID parse error into a fallback.

### 7. Config "Save provider" with an empty Display name shows a raw regex error

- Steps: `/config`, Product knowledge panel, leave Display name empty, click Save provider.
- Expected: "Display name is required" (or the field flagged `required`).
- Actual: `PUT /api/v1/config/platform/product_knowledge_provider` -> 422 and the page shows `String should match pattern '^[A-Za-z0-9 ._()-]{1,40}$'` under the field. Also an empty submit is not stopped by the browser. Reproduced.
- Suspected source: `ProductKnowledgePanel.tsx` (no `required`/client check; shows the raw pydantic message from the API).

### 8. Deactivate has no confirmation and lets an admin lock themselves out

- Steps: as an admin (throwaway `bhadm4`), `/users`, click Deactivate on your own row.
- Expected: a confirm step, or the button hidden/disabled on your own account (the bootstrap `admin` row also offers Deactivate).
- Actual: one click, `PATCH /api/v1/users/<id>/deactivate` -> 200, the session is dropped and the page jumps to `/login` with no message. Any other row deactivates on one click as well. Reproduced with `bhadm4`; I did not try it on `admin`.
- Suspected source: `Users.tsx` `handleDeactivate` (no confirm, no self check).

### 9. Expired session sends the user to /login with no explanation

- Steps: sign in, open /config, delete the `review_admin_session` cookie (same as an expired or revoked session), click the "Users" nav link.
- Expected: login page says the session expired (the code comment in `api/client.ts` calls this the "session expired" path), and ideally returns to /users after sign-in.
- Actual: the page silently switches to /login with only the empty form. No notice. Same silent result as bug 8.
- Evidence: network `GET /api/v1/users` 401 then redirect; screenshot `docs/bug-hunt/session-expired-silent.png`; no notice element on the page.
- Suspected source: `hooks/useAsyncData.ts` / `auth/AuthProvider` redirect on `isSessionExpiredError`, `screens/LoginScreen.tsx` has no expired message.

### 10. Every screen has the same page title

- Steps: sign in, then open /login, /dashboard, /users, /config, /model-routing and /memory in turn (Firefox, Playwright) and read `document.title`.
- Expected: a distinct title per screen (for example "Users - review Admin"), so tabs, history and screen readers can tell them apart (WCAG 2.4.2).
- Actual: all six show "review Admin". The unknown route /nope also redirects silently to /dashboard.
- Evidence: Playwright output of `page.title()` per route, no console errors.
- Suspected source: `apps/admin_api/frontend/index.html` static `<title>`; no per-route title in `Layout` or the screens.

### 11. A server error on the session check signs the user out

- Steps: sign in, then in Firefox (Playwright) make `GET /api/v1/auth/session` return 500 (or abort) and load /users.
- Expected: a "could not check your session, retry" state; the user is still signed in.
- Actual: the page shows the login form at /login. Once the endpoint works again, /users loads without a new sign-in, so the session was fine. A brief API outage or deploy sends every user to the login form with no message.
- Evidence: URL is /login for both 500 and aborted request; reload after restoring the route lands on /users. Screenshot `docs/bug-hunt/session-check-500-login.png`.
- Suspected source: `apps/admin_api/frontend/src/auth/AuthContext.tsx` ~line 46, the `.catch(() => setStatus("unauthenticated"))` treats every error, not only 401, as signed out.

### 12. A trailing slash on any route (e.g. /users/) gives a blank page

- Steps: sign in, then load `http://localhost:8001/users/` (also `/config/`, `/dashboard/`), or refresh after adding a slash.
- Expected: the screen renders (or redirects to `/users`).
- Actual: the page is completely blank (body text empty). Related: a missing file such as `/assets/nope.js` returns the HTML shell with 200 instead of 404.
- Evidence: console: "The stylesheet http://localhost:8001/users/assets/index-*.css was not loaded because its MIME type, text/html, is not text/css" and "Loading module from .../users/assets/index-*.js was blocked because of a disallowed MIME type". `index.html` uses relative `./assets/...` URLs, which resolve under `/users/`, and the SPA fallback answers them with HTML. Screenshot `docs/bug-hunt/trailing-slash-blank.png`.
- Suspected source: frontend `vite.config` (`base: "./"` should be `"/"`) and the static/SPA fallback in `apps/admin_api` (`resolve_safe_static_path` / catch-all route).

### 13. A long username overflows the page (no wrapping)

Steps: sign in, open /users at 1000px wide, create a user with a 126-character username (`bhlong` + 120 `w`, no spaces) and a valid password.
Expected: the success notice and the users table wrap or truncate the long name; no horizontal page scroll.
Actual: the "User ... created." notice text runs past its box and off the screen; `document.documentElement.scrollWidth` is 1566 with a 1000px viewport, so the whole page scrolls sideways.
Evidence: POST /api/v1/users 201; screenshot docs/bug-hunt/long-username.png.
Suspected source: apps/admin_api/frontend/src/components/Notice.tsx and the Users table cell (needs `break-words` / `overflow-wrap:anywhere`).

### 14. Usernames keep surrounding spaces, bidi-override and zero-width characters

- Steps: sign in as admin, open Users, create users named `  bhws1  `, `bhws2` + U+202E + `txt.exe`, and `bhws3` + U+200B (password `correct-horse-battery-1`).
- Expected: the name is trimmed and control/invisible characters are rejected (as with bug 2, which covers whitespace-only names).
- Actual: all three return 201 and are stored verbatim. The table shows `bhws2txt.exe` with the text after U+202E reversed in the stored value, and `bhws3` looks identical to a real `bhws3` user. Look-alike or spoofed accounts are possible and an admin cannot tell them apart in the list.
- Evidence: POST /v1/users 201 responses echo `"username":"  bhws1  "`; screenshot docs/bug-hunt/ws.png. No console errors.
- Suspected source: username validation in the admin API user create route (apps/admin_api, create_user_router) and the Users screen form, which do not trim or filter.
- Cleanup: all three throwaway users were deactivated.

### 15. Login with a long username returns HTTP 500

- Steps: open `/login` in Firefox, enter a 5000-character username (or 300+) and any password, Sign in. Same result with `curl` POST `/api/v1/auth/login`: 255 chars -> 401, 300 chars -> 500, 1000 chars -> 500.
- Expected: the same 401 "invalid username or password" as any other bad login (or a 422).
- Actual: `POST /api/v1/auth/login` -> 500 and the UI shows "request failed with status 500". Reproduced twice (browser and curl). A 100000-char password is fine (401).
- Evidence: Playwright (Firefox) response log `POST /api/v1/auth/login 500`; no console errors. Same cause family as bug 3 (username length).
- Suspected source: the login route looks up the username in a bounded DB column and the length overflow is unhandled (`apps/admin_api` auth routes / `PostgresUserRepository`); add `max_length` to the login request model.

### 16. No clickjacking or other security headers; admin UI can be framed by any site

- Steps: serve a page on another origin (`http://127.0.0.1:9123`) containing `<iframe src="http://localhost:8001/login">`; open it in Firefox. Also `curl -D- http://localhost:8001/login` and `/api/v1/auth/session`.
- Expected: `X-Frame-Options: DENY` or CSP `frame-ancestors 'none'`, plus `X-Content-Type-Options: nosniff` and a `Referrer-Policy`, so the sign-in and admin screens cannot be framed for clickjacking.
- Actual: none of those headers are sent; the login form renders inside the foreign-origin iframe (screenshot `docs/bug-hunt/framed-login.png`). Minor: `HEAD /` returns 405.
- Evidence: Firefox frame loaded with the submit button present; response headers contain only date, server, content-type, accept-ranges, content-length, last-modified, etag.
- Suspected source: no security-headers middleware in `apps/admin_api/main.py` / `frontend_routes.py`.

### 17. Users "new password" field has no autocomplete="new-password"

- Steps: sign in, open /users, inspect `#new-password` and `#new-username` (Playwright Firefox, `getAttribute('autocomplete')`).
- Expected: `autocomplete="new-password"` on the new-password input (and `off`/`username` handling on the new-username input) so password managers do not fill the signed-in admin's saved credentials into the Create user form, or offer to save the throwaway one as the admin's login.
- Actual: both attributes are null. The login form does set `username` / `current-password`, so only the create form is missing them.
- Evidence: DOM dump `INPUT|password||new-password|||1|true|-1|12` (autocomplete empty). No console output.
- Suspected source: apps/admin_api/frontend/src/screens/UsersScreen.tsx (create-user form inputs).

### 18. Memory queue list with a huge `offset` leaks a SQL/driver error

- Steps: signed in, from a Firefox page `fetch('/api/v1/memory-entries?offset=99999999999999999999')`.
- Expected: 422 (offset capped) or an empty list, with no internals shown.
- Actual: 400 with `invalid list request: (sqlalchemy.dialects.postgresql.asyncpg.Error) <class 'asyncpg.exceptions.DataError'>: invalid input for query argument $2: 99999999999999999999 (value out of int64 range) [SQL: SELECT memory_entry.id, ...`. Reproduced twice. `limit` is bounded (1..200) and returns clean 422s; `offset` has only `ge=0`.
- Evidence: Playwright (Firefox) response body above; same family as bug 5 (raw SQL error shown).
- Suspected source: `apps/admin_api/memory_routes.py` (`offset: Query(ge=0)` has no `le`; the exception text is echoed in the 400 detail).

### 19. Config save to an unknown org scope leaks a raw SQL/driver error

- Steps: sign in as admin, then from the page run `PUT /api/v1/config/org%3A00000000-0000-0000-0000-000000000000/memory_suppression_enabled` with body `{"value":{"enabled":false}}` and the CSRF header (the Config screen's org scope form sends the same request when the org id is not connected).
- Expected: a short 404/422 such as "unknown org".
- Actual: 400 with `{"detail":"(sqlalchemy.dialects.postgresql.asyncpg.IntegrityError) <class 'asyncpg.exceptions.ForeignKeyViolationError'>: insert or update on table \"org_repo_team_setting\" violates foreign key constraint \"org_repo_team_setting_org_id_fkey\"\nDETAI...`. Same pattern as bugs 5 and 18. Reproduced (seen twice). Leaks table and constraint names.
- Suspected source: `apps/admin_api/config_routes.py` (`SettingStoreError` handler, about line 168-170, returns `exc.detail` verbatim); no check that the org exists before the write.

### 20. Config platform setting silently coerces `"yes"` to `true` and drops unknown fields

- Steps: `PUT /api/v1/config/platform/memory_suppression_enabled` with `{"value":{"enabled":"yes"}}`, then with `{"value":{"enabled":true,"x":1}}`.
- Expected: 422 for a non-boolean, as the route docstring promises ("never silently coerced").
- Actual: both return 200 and store `{"enabled":true}`; the string `"yes"` became `true` and the extra field was dropped without notice. The UI only sends booleans, so this affects API clients only (low severity).
- Suspected source: the pydantic model for the setting value in `tenancy/settings.py` runs in lax mode (no `strict=True`, no `extra="forbid"`).

### 21. Username containing a NUL byte returns HTTP 500 on user create

- Steps: from a signed-in Firefox page, `POST /api/v1/users` with `{"username":"bh\u0000c","password":"<14 chars>","role":"viewer"}` and the CSRF header.
- Expected: 422 validation error (the same input is a clean 401 at login).
- Actual: 500 "Internal Server Error" (plain text). Reproduced once. A NUL in the password is accepted (201).
- Suspected source: `_CreateUserRequest.username` is not checked for NUL; Postgres rejects it and the driver error is unhandled in `apps/admin_api` user router (same family as bug 3).

### 22. A lone surrogate (`\ud800`) in a JSON string returns HTTP 500 on login and user create

- Steps: from the `/login` page in Firefox, `fetch('/api/v1/auth/login', {method:'POST', headers:{'content-type':'application/json'}, body:'{"username":"a\\ud800","password":"x"}'})`. Signed in, `POST /api/v1/users` with the same `\ud800` in `username` or in `password` (with the CSRF header).
- Expected: 401 for login, 422 for user create.
- Actual: 500 "Internal Server Error" (plain text), reproduced twice on login. Login needs no session, so any anonymous client can trigger it.
- Suspected source: the JSON body decodes to a str with a lone surrogate that cannot be encoded to UTF-8 (Argon2 hashing / asyncpg); no validation or handler in `apps/admin_api` auth and user routers (same family as bugs 3, 15, 21).

### 23. A NUL byte in any URL path returns HTTP 500 (no session needed)

- Steps: in Firefox, open `http://localhost:8001/%00` (or `/users%00`). Also reproduced with curl.
- Expected: the SPA page or a 404.
- Actual: 500 "Internal Server Error" (plain text) for an anonymous visitor. Other bad bytes (`/%ff`) are fine.
- Suspected source: `resolve_safe_static_path` in `apps/admin_api/frontend_routes.py` (the NUL reaches the filesystem call and raises `ValueError`, which is not caught).

### 24. A missing static file returns 200 with the HTML app shell

- Steps: in Firefox, open `http://localhost:8001/assets/nonexist.js` (also `/favicon.ico`, `/robots.txt`, `/assets/`).
- Expected: 404.
- Actual: 200 `text/html` with the SPA index page. A stale or mistyped asset URL (for example after a redeploy) loads as HTML, so the browser reports a MIME/syntax error instead of a clear 404, and crawlers see a valid page for every path.
- Suspected source: the SPA fallback in `apps/admin_api/frontend_routes.py` (line ~90) serves `index.html` for every non-API path, including paths under `/assets/` and paths with a file extension.

### 25. No request body size limit on unauthenticated login

- Steps: in Firefox on /login, `fetch('/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'a',password:'x'.repeat(2e7)})})`.
- Expected: 413 (or 422) for a body far larger than any real credential.
- Actual: the 20 MB body is read and parsed in full and answered 401 "invalid username or password" in about 200 ms. 1 MB and 100 KB behave the same.
- Evidence: Playwright Firefox script /tmp/bh/t24.mjs output `205ms 20000000 401`. A deeply nested body (`[` x 100000) is handled cleanly (400).
- Suspected source: apps/admin_api (no body-size cap on the app or the login model; see bug 15 for the same missing length limits).

### Observation (maybe by design)

- `/docs` and `/openapi.json` (Swagger UI and the full API schema) are readable without signing in.
- Usernames differ only by case (`bhtest1` / `BHTEST1`) are both accepted, so look-alike accounts are possible.

## Checked, not bugs

- Empty submit shows native "Please fill out this field." validation.
- Wrong password and unknown user return the same message (no user enumeration).
- 6th attempt returns 429 with a clear message.
- One-off Firefox "downloadable font failed" console error on first load; did not recur (font loads on later loads) — likely an aborted request, not recorded.

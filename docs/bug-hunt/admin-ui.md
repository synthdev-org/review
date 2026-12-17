# Admin UI bug hunt

Method: Playwright Firefox against http://localhost:8001 (scripts were throwaway, in /tmp/bh).

## Coverage log

- Iteration 1: login screen (empty fields, wrong password, unknown user, rate limit, protected-route redirect `/users` -> `/login`). Not yet covered: successful login, logout, session expiry, Dashboard, Users, Config, Model routing, Memory queue, back/forward, keyboard nav, narrow viewport. Note: after the rate limit trips (5 attempts / 15 min) the bootstrap admin cannot sign in from this IP until the window passes; avoid more than 4 login attempts per run.

- Iteration 2: successful login, Dashboard/Users/Config/Model routing/Memory queue direct loads (all render, no console errors), Users create validation. Not yet: logout, session expiry, back/forward, keyboard nav, narrow viewport, Config/Model routing/Memory writes. Throwaway users were deactivated (the UI and API have no delete, so they remain as DEACTIVATED rows: bhtest1, a blank-name user, BHTEST1, `bh test<b>x</b>`, bhtest2).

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

### Observation (maybe by design)

- Usernames differ only by case (`bhtest1` / `BHTEST1`) are both accepted, so look-alike accounts are possible.

## Checked, not bugs

- Empty submit shows native "Please fill out this field." validation.
- Wrong password and unknown user return the same message (no user enumeration).
- 6th attempt returns 429 with a clear message.
- One-off Firefox "downloadable font failed" console error on first load; did not recur (font loads on later loads) — likely an aborted request, not recorded.

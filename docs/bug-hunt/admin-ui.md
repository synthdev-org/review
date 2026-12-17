# Admin UI bug hunt

Method: Playwright Firefox against http://localhost:8001 (scripts were throwaway, in /tmp/bh).

## Coverage log

- Iteration 1: login screen (empty fields, wrong password, unknown user, rate limit, protected-route redirect `/users` -> `/login`). Not yet covered: successful login, logout, session expiry, Dashboard, Users, Config, Model routing, Memory queue, back/forward, keyboard nav, narrow viewport. Note: after the rate limit trips (5 attempts / 15 min) the bootstrap admin cannot sign in from this IP until the window passes; avoid more than 4 login attempts per run.

## Confirmed bugs

### 1. Keyboard focus is lost after a failed login

- Steps: open `/login`, type `admin` and a wrong password, press Enter in the password field.
- Expected: focus returns to a form control (or the error), so a keyboard user can retype.
- Actual: `document.activeElement` is `BODY` once the error shows (reproduced twice). Keyboard users must tab from the page start. The same happens on the 429 message.
- Evidence: `docs/bug-hunt/login-focus-lost.png`; probe `document.activeElement.tagName === "BODY"`.
- Suspected source: `apps/admin_api/frontend/src/screens/Login.tsx` — inputs and button get `disabled={submitting}`, and a disabled focused element drops focus. Use `readOnly` / `aria-disabled`, or refocus after the error.

## Checked, not bugs

- Empty submit shows native "Please fill out this field." validation.
- Wrong password and unknown user return the same message (no user enumeration).
- 6th attempt returns 429 with a clear message.
- One-off Firefox "downloadable font failed" console error on first load; did not recur (font loads on later loads) — likely an aborted request, not recorded.

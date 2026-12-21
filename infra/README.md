# Deploying review to the shared VM

review runs on the knowhow VM (Proxmox VM 105, `mystery-infra`) as its own compose
project (`review`) with its own Postgres container and volume. It shares only the host,
Docker, the Doppler CLI and Caddy. Nothing here touches knowhow's containers or data.

## One-time prerequisites

1. **DNS:** `review.mystery.digital` (record is in `mystery-infra`; apply with `just run cloudflare_dns.yml`).
2. **Caddy import:** redeploy knowhow once with its `Caddyfile.j2` that ends in
   `import /etc/caddy/conf.d/*.caddy`. This role refuses to run without it.
3. **Doppler:** a `review` project, config `prd`, and a service token for it. Secrets:
   `POSTGRES_PASSWORD`, `REVIEW_ADMIN_API_ADMIN_BOOTSTRAP_USERNAME`, `..._PASSWORD`,
   `REVIEW_ADMIN_API_ADMIN_CSRF_SECRET`, `REVIEW_ADMIN_API_PUBLIC_BASE_URL`,
   `REVIEW_WEBHOOK_API_GITHUB_APP_ID`, `..._GITHUB_APP_PRIVATE_KEY`, `..._GITHUB_WEBHOOK_SECRET`,
   `REVIEW_WORKER_GITHUB_APP_ID`, `..._GITHUB_APP_PRIVATE_KEY`, and the LLM endpoint, key and
   model (`REVIEW_WORKER_LLM_*`). See `.env.example` for the rest.
4. **GitHub App** for review, with its webhook URL set to `https://review.mystery.digital/webhooks/github`.
   The VM is tailnet-only, so GitHub cannot reach that URL until a public route to
   `/webhooks/github` exists (a Cloudflare Tunnel or a proxy on a public host).

## Deploy

From `infra/ansible`, with the token in a mode-600 file that you delete afterwards:

```sh
ansible-playbook playbook.yml --check --diff -e @token.yml -e review_domain=review.mystery.digital
ansible-playbook playbook.yml -e @token.yml -e review_domain=review.mystery.digital
```

`review_git_ref` (default `HEAD`) is shipped with `git archive`, so the VM needs no GitHub credentials.
Check with `systemctl is-active review` and `docker compose -p review ps`.
The Postgres data lives in the `review_pgdata` volume; stopping or redeploying never removes it.

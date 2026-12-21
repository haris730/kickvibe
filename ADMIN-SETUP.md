# Kick Vibes Admin Setup

The admin API and dashboard are deployed to the preview environment only. Before first login, add two secrets to the Cloudflare Pages project.

## Preview-only variables

In Cloudflare Dashboard, open **Workers & Pages → kickvibe → Settings → Variables and Secrets**. Select the **Preview** environment (not Production).

Add these variables:

- `ADMIN_SETUP_TOKEN` — Secret. Generate a long random value and keep it private.
- `SESSION_SECRET` — Secret. Generate a different long random value (at least 32 random bytes).
- `ADMIN_EMAIL` is already configured as a preview-only plain-text variable.

For Windows PowerShell, generate a secure 64-character value with:

```powershell
$b = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
[BitConverter]::ToString($b).Replace('-', '').ToLower()
```

Run the command twice to get two different values. Use one for each secret. Never commit either value to GitHub or send it in chat.

Save the variables and trigger a new preview deployment. Then open `/admin/`, complete the one-time setup using the value saved as `ADMIN_SETUP_TOKEN`, and create a password of at least 12 characters. The setup code is only accepted while no admin account exists.

**Important:** Do not add these secrets to Production until the preview has been tested and the production rollout is explicitly approved.


<!-- Preview deployment refresh after admin auth hashing update. -->

<!-- Trigger branch preview after path filter reset. -->

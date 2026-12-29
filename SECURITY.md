# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the `main` branch.

| Version | Supported |
| :--- | :--- |
| Latest release / `main` | Yes |
| Older releases | No |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities via public GitHub issues.**

Instead, use one of the following private channels:

1. **GitHub Private Vulnerability Reporting (Preferred)**: Go to the repository's **Security** tab -> **Advisories** -> **Report a vulnerability**.
2. **Email**: Send details to `<YOUR_SECURITY_EMAIL>` with the subject `[openRunner Security] <short summary>`.

Please include:
- A clear description of the vulnerability and potential impact.
- Step-by-step reproduction instructions (or a minimal proof-of-concept file/JSON payload).
- Affected version / platform (Android, iOS, Web, or `@openrunner/core`).

### What to Expect

- We aim to acknowledge receipt within **72 hours**.
- Once confirmed, we will work on a fix and coordinate disclosure before publishing a patched release and advisory.

---

## Security & Privacy Scope

Areas we treat with high priority:

- **BYO AI API Key Storage**: Keys must remain in OS-backed secure storage (`expo-secure-store` / Keychain / Keystore) and never leak into logs, backups, or third-party endpoints.
- **Untrusted File & JSON Imports**: Defensive parsing of user-imported GPX, TCX, FIT, Strava ZIP archives, `openrunner://import` deep links, and AI-generated JSON plans/patches.
- **Release APK Integrity**: Official Android APKs attached to GitHub Releases are signed with the project release certificate and published alongside a `SHA256SUMS.txt` file so users can verify downloads before installing:

```bash
sha256sum -c SHA256SUMS.txt
```

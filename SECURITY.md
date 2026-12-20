# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| `0.2.x` | Yes |
| `0.1.x` | No — please upgrade to `0.2.1` or later |

## Threat Model & Local-First Design

OpenAccess Guard runs completely locally with zero outbound network requests, zero telemetry, and zero external font or API calls.

Key local security boundaries:
- **Symlink containment:** File traversal resolves canonical real paths (`fs.realpath`) and refuses to follow symlinks outside the authorized build directory.
- **Path traversal rejection:** Relative HTML references that escape the build root (e.g. `../../etc/passwd`) are flagged as unsafe traversal references rather than read from disk.
- **No dynamic code execution:** Static HTML is parsed strictly with `parse5` (never executed in a VM or injected via `innerHTML`).

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, use GitHub's private Security Advisories feature on the repository (`Security` → `Report a vulnerability`) and include:
1. A concise description of the issue and affected version.
2. Minimal reproduction steps (e.g., crafted HTML fixture or CLI invocation).
3. Impact assessment.

We will acknowledge reports within 72 hours and coordinate a fix before public disclosure.

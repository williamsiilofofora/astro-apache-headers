# Security Policy

## Supported Versions

Only the latest stable release of `astro-apache-headers`
is actively supported with security updates.

| Version | Supported |
| --- | --- |
| Latest stable release | :white_check_mark: |
| Older releases | :x: |
| Pre-release and staging versions | :x: |

## Reporting a Vulnerability

If you discover a potential security vulnerability,
please report it privately using GitHub:

[Report a vulnerability](https://github.com/williamsiilofofora/astro-apache-headers/security/advisories/new)

**Do not report security vulnerabilities through public GitHub issues.**

Please include the following information:

- A description of the vulnerability.
- The affected package version.
- Astro, Node.js, and Apache versions.
- Relevant configuration options.
- Steps to reproduce the issue.
- Potential security impact.
- A minimal proof of concept, if available.

Do not include credentials, tokens, or sensitive information.

## Security Scope

Security reports may include, but are not limited to:

- Content Security Policy (CSP) generation.
- Incorrect or unsafe HTTP security headers.
- Apache configuration and `.htaccess` generation.
- Configuration or directive injection.
- Path traversal and unintended filesystem access.
- Unsafe handling of user-provided configuration.
- Dependency-related vulnerabilities.

## Responsible Disclosure

Please allow the maintainer a reasonable amount of time
to investigate and address the vulnerability before
public disclosure.

Reports are reviewed on a best-effort basis.
Response and remediation times may vary depending on
severity, complexity, and maintainer availability.

## Security Limitations

`astro-apache-headers` assists developers in generating
Apache configuration files and HTTP security headers.

It does not replace a comprehensive security audit,
secure development practices, or proper server configuration.

Users should review the generated configuration and
validate its compatibility with their deployment environment.

## Acknowledgments

Responsible security research and constructive
vulnerability reports are welcome and appreciated.

Thank you for helping improve the security of
`astro-apache-headers`.

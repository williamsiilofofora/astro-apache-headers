# Contributing to astro-apache-headers

Thank you for your interest in contributing to
`astro-apache-headers`!

Contributions, bug reports, documentation improvements,
and constructive feedback are welcome.

## Development Requirements

- Node.js >= 20.19.0
- npm
- Git
- Apache HTTP Server for Apache integration testing

## Getting Started

1. Fork the repository.
2. Clone your fork.
3. Create a dedicated branch for your changes.
4. Install dependencies:

   npm ci

## Development Commands

| Command | Description |
| --- | --- |
| `npm run build` | Build the package |
| `npm run typecheck` | Run TypeScript type checking |
| `npm test` | Run unit and integration tests |
| `npm run test:apache` | Run Apache integration tests |
| `npm run test:all` | Run the complete test suite |
| `npm run test:pack` | Validate the packaged distribution |

## Code Guidelines

- Use TypeScript and preserve type safety.
- Keep changes focused and maintainable.
- Avoid unnecessary dependencies.
- Preserve compatibility with supported Astro versions.
- Consider Windows and Linux compatibility.
- Avoid introducing breaking changes without discussion.
- Update documentation when behavior changes.
- Add regression tests for bug fixes.

## Security and Performance

This project generates Apache configuration files
and HTTP security headers.

Contributions must pay particular attention to:

- Content Security Policy correctness.
- Safe handling of configuration values.
- Filesystem and path safety.
- Apache directive validation.
- Deterministic output.
- Build-time performance.
- Backward compatibility.

Do not weaken security defaults without a clear
technical justification.

## Reporting Bugs

Before opening an issue:

- Check whether the issue has already been reported.
- Verify that you are using the latest stable release.
- Provide a minimal reproducible example.
- Include relevant environment and configuration details.

For security vulnerabilities, please follow the
[Security Policy](SECURITY.md).

## Pull Requests

Before submitting a pull request:

- Keep the changes focused on a single concern.
- Run TypeScript type checking.
- Run the relevant test suites.
- Add tests for new behavior or bug fixes.
- Update documentation where necessary.
- Explain the motivation and impact of the changes.

Changes affecting Apache configuration should also
be validated using the Apache integration tests.

Please do not modify the package version or publish
the package as part of a contribution.

## Commit Messages

Conventional Commits are encouraged.

Examples:

- `feat: add new configuration option`
- `fix: correct CSP hash generation`
- `docs: improve configuration examples`
- `test: add regression coverage`
- `refactor: simplify header generation`
- `chore: update development dependencies`

## License

By contributing to this project, you agree that your
contributions will be licensed under the MIT License.

Thank you for helping improve astro-apache-headers!
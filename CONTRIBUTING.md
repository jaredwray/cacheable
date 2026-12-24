# Contributing to Cacheable

Thank you for helping improve Cacheable. A small example that shows the problem helps us test a fix.

Anyone can open an issue. Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

## How to Contribute

Report suspected vulnerabilities privately. Follow the [security policy](SECURITY.md).

For everything else, [search existing issues](https://github.com/jaredwray/cacheable/issues) first.
If someone already reported the problem, add your findings there.
Otherwise, [open an issue](https://github.com/jaredwray/cacheable/issues/new/choose).

- **Report a bug.** Give the package and runtime versions. Include the smallest example or steps that reproduce the problem. Tell us what you expected and what happened. Include the cache store and its configuration. For expiration problems, give the TTL and its units.
- **Request a feature.** Describe your goal, what you tried, and where the current behavior falls short. Show the result you need.
- **Improve the documentation.** Link to the page or section. Suggest a correction.
- **Share a diagnosis.** Add a possible cause or a test that fails. You do not need to prepare a patch.
- **Verify a fix.** Run the example again. Tell us which version you tested and what happened.

Remove credentials and private data from all examples and logs.

We credit contributors in issues, pull requests, and release notes. We usually release fixes and features once a month.

## Pull Requests for Collaborators

1. Create a branch for the change.
2. Start Redis as described in [Testing Environment](#testing-environment).
3. Run `pnpm i && pnpm build && pnpm test`.
4. For a bug fix, check that the test fails before the fix and passes afterward.
5. Open a pull request. Link the relevant issue. Explain the change and how you verified it.
6. Address review feedback. Resolve conflicts. Make sure all required checks pass before merge.

# Testing Environment

To do testing you need to have redis installed on your machine. Have docker installed and run the following command to start a redis container:

```bash
pnpm test:services:start
```

# Releasing

Maintainers publish releases to npm via the
[`release`](.github/workflows/release.yml) GitHub workflow, driven by
[`scripts/release.mjs`](scripts/release.mjs). Versions are set manually — the
tooling never bumps them.

## How it works

1. **Set versions manually.** Bump the `version` field of each package you want
   to release (usually in a "release" PR) and merge it to `main`.
2. **Publish a GitHub release.** Publishing a (non-pre) release triggers the
   `release` workflow — in lockstep with the website deploy, which also runs on
   `released`. (You can also run it manually from the Actions tab.)
3. **The script decides what to stage.** For every publishable workspace
   package it compares the local `version` against the npm registry:
   - already published → **skip**
   - new version, or package not yet on npm → **stage**
   - below the registry's `latest` → **refuse** (won't roll `latest` back)
4. **It packs and stages in dependency order** (e.g. `@cacheable/utils` before
   `cacheable`) with `pnpm stage publish ./packed/*.tgz`, provenance, using
   pnpm only, aborting on the first failure. A maintainer then promotes each
   staged version with 2FA.

Private packages and the internal `@cacheable/benchmark` harness are never
published (see `IGNORED_PACKAGES` in the script).

## Dry run

Validate a release without staging anything — prints the plan and packs each
package via `pnpm pack`:

```sh
node scripts/release.mjs --dry-run   # locally
```

Or run the **release** workflow manually from the Actions tab with the **Dry
run** input checked. `node scripts/release.mjs --json` emits the plan as
machine-readable JSON.

## Authentication: OIDC trusted publishing (+ provenance)

The workflow stages **tokenlessly** via npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers/) over OIDC, and
attaches a [provenance](https://docs.npmjs.com/generating-provenance-statements/)
attestation. The job grants `id-token: write`, runs on a GitHub-hosted runner,
and every package declares a matching public `repository` field — the
preconditions provenance requires.

**One-time setup on npmjs.com — for each published package** add a Trusted
Publisher under *Settings → Publishing access*:

- Provider: **GitHub Actions**
- Repository: `jaredwray/cacheable`
- Workflow filename: `release.yml`

The workflow is **fully tokenless** — there is no `NPM_TOKEN` secret. Every
published package must have a trusted publisher configured before the workflow
can stage it; until then that package's stage step fails to authenticate.
Configure the trusted publisher as **stage-only** so CI cannot publish live.

One caveat: OIDC cannot perform the *first ever* publish of a brand-new package.
When adding a new package, publish its initial version once manually (e.g.
`pnpm --filter <name> publish --access public` while logged in to npm), then add
its trusted publisher so every subsequent release flows through this workflow.

# Code of Conduct

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md) in all project discussions.

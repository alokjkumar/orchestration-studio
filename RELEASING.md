# Releasing Orchestration Studio

How a version is released. npm is the distribution channel: GitHub Releases carry the release notes and link to npm, with no attached package files.

Nothing in this process publishes, tags or pushes on its own. Publication to npm always needs the maintainer's explicit approval: approving the `npm-publish` environment for the release workflow, or, for the first release, running the publish command.

## Versions

Versions follow [Semantic Versioning](https://semver.org/). For the definition format, a **breaking** change is one that makes a valid definition or scenario file invalid, or changes its simulated result (see `CHANGELOG.md`). Breaking changes bump the major version, new capabilities the minor version, and fixes the patch version. A published version is never reused.

## Every release

1. **Prepare** on a `release/<version>` branch, cut from `main`:
   - Run `npm version <version> --no-git-tag-version`. It updates `package.json` and `package-lock.json` together.
   - Give the `CHANGELOG.md` entry its heading `## <version> (YYYY-MM-DD)`.
   - Point the README's repository links at the new tag: `…/blob/v<version>/…`.
   - Update the README's "Compatibility" section to list only the platforms and Node.js versions that passed CI.
2. **Run the pre-tag checks:**
   ```sh
   npm run release:check -- --stage pre-tag
   ```
   This needs a clean tree, a release version that agrees with the lockfile, a dated changelog entry, the repository metadata, README links at this version's tag, no "TODO before publication" markers, a tag that doesn't exist yet, and no `"private": true`. It then runs the typecheck, the tests, and the acceptance test, which builds, packs and audits the package and tests it in a separate workspace. Before publication is authorised, `--allow-private` runs it as a dry run.
3. **Open the pull request.** Review the documentation (`CONTRIBUTING.md`), wait for CI to pass (Linux and Windows with every Node.js version, macOS with Node.js 24), then merge it with a merge commit. Before tagging, check the "CI (macOS)" run on the merge commit (all three Node.js versions). A job that fails there blocks the release. A job that never got a runner, even after the automatic re-runs, does not: the pull request's macOS check ran on the same code. Say so in the release notes.
4. **Tag the merge commit** on `main` with an annotated tag, and push it:
   ```sh
   git switch main && git pull
   git tag -a v<version> -m "v<version>: <summary>"
   git push origin v<version>
   ```
5. **Publish** (from 1.0.1 onwards):
   - Go to Actions > **Release** > Run workflow, with tag `v<version>`.
   - The workflow waits for your approval of the `npm-publish` environment.
   - It then runs the publication checks: `release:check --stage publish`. These confirm that:
     - the tag is annotated, matches the version, and is on `main`;
     - the changelog entry is dated;
     - the version is not on npm, and the package name is still this package (rechecked immediately before publishing);
     - the tarball, packed from the tag, passes the audit and the acceptance test.
   - It runs `npm publish --dry-run`, then publishes that exact tarball through npm trusted publishing, with provenance.
6. **Verify the registry install** in a clean directory, away from this repository:
   ```sh
   npx orchestration-studio@<version> init check-<version> --template transaction-processing
   cd check-<version> && npm install && npx orchestration-studio validate && npx orchestration-studio test && npm run open
   ```
7. **Create the GitHub Release** from the tag, with the changelog entry as the notes and no attached files:
   ```sh
   gh release create v<version> --verify-tag --title "v<version>" --notes "<the CHANGELOG entry>"
   ```

## The first release (1.0.0)

Done on 2026-12-24; kept as a record of how the repository and the package were set up. The first release also made the repository public. Each gate below needed the maintainer's separate approval.

1. **Prepare the public history.** The development repository's history contains material that stays private (design plans), so the public repository starts from a filtered copy. The original is kept unchanged, as a local archive with its pre-release tags `v0.1.0`–`v0.6.0`.
   - Clone the repository as a mirror, outside it: `git clone --mirror <archive> orchestration-studio-public.git`.
   - In the mirror only, run `git filter-repo`:
     - `--invert-paths --path .claude/plans/ --path docs/migration-v2.md` removes the plans;
     - `--mailmap <file>` sets the public author address;
     - delete the pre-release tags (`git tag -d v0.1.0 … v0.6.0`), so the public release history starts at `v1.0.0`.
   - Verify:
     - the filtered `main^{tree}` equals the archive's `main^{tree}` (the same files);
     - `git log --all -- .claude/plans docs/migration-v2.md` is empty;
     - a search of every commit finds no credentials, personal paths or private addresses;
     - the commit messages have been read;
     - only `main` remains, with no tags yet.
2. **Create the repository and push** (approval): create `alokjkumar/orchestration-studio` as a private repository and push the filtered `main`. From now on, the public repository is the canonical development repository. Work continues in a fresh clone of it; the archive is not developed further.
3. **Configure the repository** (all free on public repositories):
   - a ruleset on `main`:
     - require a pull request with **0** approvals;
     - require the status checks `CI passed` and `Documentation impact recorded`;
     - block force pushes and deletion;
     - allow merge commits only;
   - Actions > General:
     - require approval for workflows from all outside contributors;
     - default workflow permissions read-only;
   - private vulnerability reporting, secret scanning and push protection, and Dependabot alerts;
   - an environment `npm-publish` with you as the required reviewer, "Prevent self-review" **off** (so a sole maintainer approves their own release), and deployment limited to tags `v*`.
4. **Make the repository public** (approval). The full CI matrix (Linux, macOS and Windows × Node.js 22, 24 and 26) then runs on free runners. Run it on `main` (Actions > CI > Run workflow) and require it to pass before going further. (Pull requests run macOS with Node.js 24 only; pushes to `main` and manual runs cover the full matrix, so check the run on the release commit on `main`.) Record what passed in the README's "Compatibility" section, through a pull request.
5. **Run the pre-tag checks without `--allow-private`.** Removing `"private": true` is its own commit, in a pull request, made only once publication is authorised. Merge it, then tag `v1.0.0` on the merge commit and push the tag.
6. **Publish manually** (approval). npm trusted publishing is configured on a package that already exists, so the first version is published by the maintainer, with two-factor authentication, from a clean clone of the tag:
   ```sh
   git clone --branch v1.0.0 https://github.com/alokjkumar/orchestration-studio.git os-release && cd os-release
   npm ci
   npm run release:check -- --stage publish --tag v1.0.0 --out ../release-out   # rechecks the name on npm
   npm publish "$(cat ../release-out/TARBALL)" --dry-run --access public
   npm publish "$(cat ../release-out/TARBALL)" --access public
   ```
   npm takes a few minutes to process a new package. Meanwhile the package shows a placeholder version, `0.0.0-stage` ("Temporary package placeholder for staged publishing"), which stays in its version list; wait until `npm view orchestration-studio@<version>` answers before the check after publishing.
7. **Secure future releases:**
   - on npmjs.com, add the trusted publisher for the package: GitHub Actions, `alokjkumar/orchestration-studio`, workflow `release.yml`, environment `npm-publish`. Under "Allowed actions", allow `npm publish` (the Release workflow runs it; `npm stage publish` alone would make it fail) and leave `npm dist-tag` off (the workflow never changes tags);
   - set publishing access to "Require two-factor authentication and disallow tokens";
   - from then on, publish only through the Release workflow (no npm tokens anywhere).
8. Continue with steps 6 and 7 of "Every release".

## If a release is defective

- Don't reuse or overwrite the version: publish a fixed version (usually a patch) through the normal process.
- Deprecate the defective version so installs warn: `npm deprecate orchestration-studio@<version> "<what is wrong>; use <fixed version>"`.
- If `latest` must point elsewhere before the fix is out: `npm dist-tag add orchestration-studio@<good version> latest`.
- `npm unpublish` is only for serious cases (for example leaked data), within npm's 72-hour window and its other conditions. A security problem is also handled as described in `SECURITY.md`.
- Note the problem in the GitHub Release and the changelog entry of the fix.

## Costs

The CI and release workflows use only standard GitHub-hosted runners (`ubuntu-latest`, `windows-latest`, `macos-latest`), which are free for public repositories. macOS runners are sometimes short: a job that GitHub cancels after about 15 minutes with "The job was not acquired by Runner" ran no code. `ci-rerun.yml` re-runs such jobs up to twice; after that, re-run them by hand (`gh run rerun <run> --failed`) rather than treating it as a test failure. On `main`, macOS runs in its own workflow ("CI (macOS)"), so a shortage there never turns the main CI run red. There are no larger or self-hosted runners, no external services, no scheduled workflows, and no artefacts, apart from failure logs kept for 3 days. While the repository is private, CI runs only on Linux automatically, because private repositories are billed by the minute (Windows ×2, macOS ×10). Keep the account's Actions budget at $0 so that nothing can be charged.

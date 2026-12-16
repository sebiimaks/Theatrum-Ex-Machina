# Building from source

[Back to the user guide](./README.md)

Use the [release downloads](https://github.com/sebiimaks/Theatrum-Ex-Machina/releases) to install a published application. The commands below are for development and package verification.

## Prerequisites

Use Node.js 24 (the version in `.nvmrc`) or Node.js 22.13 or later in the 22.x line. Run `npm ci` to install the locked dependencies. Build natively on Apple Silicon with macOS 13 Ventura or later, or on AMD64 Linux. Media-tool compilation requires `curl`, `make`, `pkg-config`, `tar` and a C compiler. Linux also requires `nasm` and `xz`.

Run `npm run media:ensure` before the first test or development session and after a media-tool update. It checks both executables and rebuilds them from pinned sources when needed. Electron downloads its runtime on first use. The notice generator also requests the pinned runtime so it can include the matching Chromium licences.

Review [LICENSE](./LICENSE), [third-party notices](./legal/THIRD_PARTY_NOTICES.txt), and [media-tool licensing](./legal/MEDIA-TOOLS.md) before distributing a package.

## Validation

From a fresh Git checkout, run the following commands in order. On a headless Linux host with Xvfb installed, use `xvfb-run --auto-servernum npm test` for the test step.

```sh
npm ci
npm run check
./node_modules/.bin/install-electron
npm run media:ensure
npm test
npm run build:prod
```

`npm run check` checks the desktop, renderer, worker, Angular templates and TypeScript tests, then runs lint. `npm run build:prod` compiles the app without packaging it. Use `npm start` for development.

Fix all lint warnings before submitting a change. The lint check covers TypeScript files in the project root, `interfaces/`, `node/` and `src/`, including the test suites. Keep temporary checkouts and generated fixtures under `tmp/`.

Use `import type` for interfaces and keep runtime imports for Angular dependency injection. The renderer type check uses `--verbatimModuleSyntax` and Angular checks constructor injection tokens. When changing an Electron message, update its argument or reply type in `interfaces/electron-bridge.ts` and test the corresponding runtime checks.

The [validation workflow](./.github/workflows/validation.yml) runs these checks on pushes to `main` and on pull requests targeting `main` in the fork. It has read-only repository permissions and does not package, upload or publish the app. Debian package testing remains a separate manual workflow.

When adding a test under `node/`, give it a `.test.ts` or `.test.mjs` suffix and register a `test:` script in `package.json`. Run TypeScript tests with `ts-node --preferTsExts --project tsconfig.persistence-tests.json` so local JavaScript from an earlier build cannot mask source changes.

### Build archive compatibility

The build tools use the pinned `tar` 8 package through [a local adapter](./bin/tar-streams/index.cjs). It converts the Node streams used by `pacote` and `node-gyp`. Archive creation fails if an input is missing. Extraction also fails if an entry cannot be written. Keep `bin/tar-streams/` alongside the manifests when running `npm ci`. The media build scripts use BSD tar on macOS and GNU tar on Linux. The npm CLI also manages its own copy of `tar` outside the project dependency tree.

When a tool supports `tar` 8 directly, remove its override and update the resolution checks in [the archive tests](./node/build-archives.test.mjs) to cover the new dependency layout. Keep checking every installed copy against the reviewed, patched version. Run `npm ls tar --all`, `npm run test:build-archives` and `npm audit --audit-level=high` after a clean install.

### Privacy checks before distribution

Use repository-relative paths in documentation and synthetic locations in tests. Run `npm run test:build-validation` in a Git checkout to check tracked text files for local account paths.

Generate the companion archive with the matching app build. The archive includes only the required source files, licences, build manifest and build script. Packaging normalises ownership, permissions and timestamps and excludes filesystem metadata. Both package verifiers check the member list and ownership before extraction. Run `npm run test:package-media-source` to test the packaging rules. Regenerate older archives and checksums before distribution.

## Identifying a test package

Run test packaging from a Git checkout. The macOS and Linux test commands embed the full commit and clean or dirty status in the packaged `package.json` under `theatrumBuild`. After verification, `release-test/TEST-BUILD.json` lists the commit, working tree status, version and platform. A dirty build includes local changes that cannot be reconstructed from the commit alone. Keep the record with the test package and use only packages marked `verified`. The manual Debian workflow requires a clean checkout matching the workflow commit.

## Production preflight

Production package commands use `release:prepare` to run `release:preflight` before compilation and again immediately before packaging. Both checks must see the same commit. Use a clean `main` checkout in the canonical `Theatrum-Ex-Machina` directory. Both fetch and push for `origin` must point exclusively to `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`. Git must have `extensions.worktreeConfig` enabled and `vha.releaseWorktree=true` set for the designated worktree.

`npm run electron` selects `electron:mac:release` on Apple Silicon or `electron:linux:release` on Linux AMD64. Each command disables publishing, creates the matching media source archive and runs the platform verifier.

Use the test package commands below for development builds. Do not bypass the release preflight.

## macOS ARM64

For a local production ZIP, run:

```sh
npm run electron:mac:local
```

This runs the release preflight, builds the application and ARM64 ZIP in `release/`, creates the matching media-source archive, and verifies the packaged application and licensing payload. It neither publishes a release nor installs the app. The application is unsigned and unnotarized.

`npm run electron:mac:release` builds and verifies a DMG instead. DMG creation requires temporary disk-image mounts outside the repository; use the ZIP command when the build must remain within a workspace.

For an unpacked development test application in `release-test/`, run:

```sh
npm run electron:mac:test
```

Test packages are not production releases.

## Debian/Ubuntu AMD64 test packages

The manual [Linux Debian package workflow](https://github.com/sebiimaks/Theatrum-Ex-Machina/actions/workflows/linux-deb.yml) builds natively on GitHub's Ubuntu 22.04 AMD64 runner. It compiles the reviewed FFmpeg and x264 sources, runs the static and automated test suites, builds and installs the `.deb`, verifies architecture and linkage, checks application contents and desktop integration, validates licensing and corresponding source, exercises media extraction, starts the packaged app under Xvfb, and verifies SHA-256 checksums.

The workflow also installs the package in fresh Debian 12 (Bookworm) and Debian 13 (Trixie) containers. It checks library linkage using only the package’s declared dependencies before adding Xvfb for a startup check. These container startup checks disable Chromium sandboxing and GPU acceleration; they do not replace normal desktop testing.

The expiring Actions artifact includes the commit in its name. It contains the `.deb`, its platform-qualified media-source archive, `TEST-BUILD.json` and `SHA256SUMS-linux-amd64`. The workflow has read-only repository permissions and cannot publish a GitHub release.

For a local development package, run `npm run electron:linux:test` on an AMD64 Linux host. A designated native Linux AMD64 production worktree can run `npm run electron:linux:release` for the release package and verification path.

## Desktop checks before distribution

Use a disposable catalogue and sample videos on a normal desktop. Record the test build commit, operating system and desktop environment.

- On Debian 13 XFCE, check the sort, view and settings dropdowns in light and dark themes. Check readability at rest, on hover and with keyboard selection.
- Open multiple `.scaena` files from the file manager with the app closed, then repeat with it running. Include spaces and non-ASCII characters in filenames. Confirm each selection opens once in order.
- Open a catalogue with an offline removable drive or network volume. Reconnect it, grant access when prompted, rescan and verify playback, thumbnails and saved metadata.
- Verify installation, file associations, catalogue saving and moving a disposable video to the Trash.

## Distribution contents

Every published application must be accompanied by the exact matching media-source archive, a checksum manifest, and the licence and build materials required by its FFmpeg and x264 executables. GitHub's automatically generated project-source archives do not replace the media-source archive.

Packaged applications include the project MIT licence, version-pinned Node/runtime notices, production renderer notices, Electron's MIT licence, Chromium's third-party credits, and media-program notices. Locally built applications do not include automatic update checking.

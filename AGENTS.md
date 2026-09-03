# AGENTS.md

This repository is the independently released `dsh-auto-chrome-tool` out-of-tree plugin for DeepSeek Harness. When checked out inside the integration workspace, the parent `../AGENTS.md` also applies. This file keeps the repository safe when it is opened alone.

## Product boundary

- The plugin owns the DSH Host/Web integration, isolated Browser Worker, loopback bridge, versioned extension protocol, MV3 extension, artifacts, setup flow, settings surface, and browser tools documented in this repository.
- DeepSeek Harness owns Agent, Session, Tool registration semantics, approval, permission, sandbox, workspace, profile, persistence, and model routing. Extend public seams; do not fork or copy them.
- Chrome owns final extension installation, local-network permission, and browser security policy. Never silently modify Chrome profiles, preferences, cookies, password storage, or extension policy.
- The Electron shell may package and launch this plugin but must not reimplement its behavior.

## Package and development constraints

- Keep this an independent npm package and Git repository. Never require a sibling `deepseek-harness` source checkout at runtime or publish relative imports into it.
- Use only declared public DSH/Cordis exports at the exact compatible versions in `package.json`. Update the integration compatibility baseline when those versions change.
- Keep strict TypeScript and ESM. Host, Web client, Browser Worker, protocol, extension runtime, services, setup, settings, and tools must remain separately testable.
- Keep the extension protocol versioned and validate every message, origin, nonce/HMAC, size, concurrency, timeout, URL, filesystem, and artifact boundary.
- All Cordis registrations and long-lived resources require lifecycle disposal. Unload, failure, cancellation, or Worker rollover must not leave listeners, routes, sockets, timers, sessions, or pending requests.
- Browser page content belongs to the isolated Worker. The parent Agent receives only the bounded typed result and explicit artifact delivery state defined by the plugin.
- Read Session history only through public immutable accessors such as `snapshotEvents()` and `eventAt()`; never depend on Harness's private live event storage.
- Preserve DSH approval for extension preparation and other privileged actions. No initialization path may manufacture approval or bypass sandbox policy.
- Deployment-varying values belong in the validated `Config` and complete `cordis.patch.yml` row. Do not hide operational tunables in constants.
- Update README, architecture, security, development, verification notes, schemas, and user-facing locale strings with the behavior they describe.

## Testing constraints

- Run focused tests while developing. Before handoff run `npm run check`.
- Keep `npm run check` covering type checking, built Host/Web/extension artifacts, unit and integration behavior, coverage, packaging tests, and keyless tool snapshots.
- Every bug fix adds a regression test. Test protocol failure, auth rejection, size/concurrency/time limits, redaction, cancellation, cleanup, and partial artifact delivery where affected.
- Verify the packed tarball contains the Host entry, Web client, type declarations, source maps, `cordis.patch.yml`, docs, and complete MV3 extension assets. Source-tree success is insufficient.
- Simulator tests prove protocol and bridge behavior only. They must never be reported as a successful real Chrome extension connection.
- Never weaken assertions, coverage, security checks, or deterministic snapshots to obtain a passing gate.

## Acceptance constraints

1. Pack the plugin and install that `.tgz` into a fresh DSH Web profile at the exact supported Harness version.
2. Verify package discovery, the Cordis row, Web client/settings route, Host startup, tool catalog, and clean shutdown from the installed package.
3. Install `dsh-auto-schedule` into the same profile and verify ids, routes, settings, config, tools, and lifecycle coexist.
4. Run the extension simulator layer, then separately run a user-approved real Chrome MV3 layer when claiming browser acceptance.
5. Real Chrome acceptance must include extension download/deployment, manual Chrome confirmation, pairing, local-network permission when presented, page observation/action, screenshot or artifact delivery, disconnect/reconnect, and shutdown cleanup.
6. Record the DSH/plugin/Chrome versions, platform, commands, automated versus manual layer, and remaining limitations. Remove tokens, browser/user data, and machine-specific absolute paths from retained reports.

## Repository hygiene

- Do not commit `node_modules/`, `lib/`, `extension/dist/`, coverage, `output/`, `.playwright-cli/`, `.dsh-auto-chrome/`, logs, archives, secrets, or browser profile data.
- Inspect `git status` before edits and before commits. Preserve unrelated changes. Do not commit, tag, publish, push, force-push, or rewrite history unless explicitly requested.

<!-- This file is generated from ../../CHANGELOG.md by scripts/sync-manual-changelog.js. -->

# Changelog

All notable changes to this project are documented in this file.


<a id="version-1.2.1"></a>
<a id="v1.2.1"></a>
## [1.2.1] - 2026-12-03

### Fixed

- Migrate wallet secrets only after successful authentication and preserve the
  vault on failed migration.
- Require fresh authorization for secret actions, enforce wallet idle expiry, and keep failed producer pre-authentication local.

### Upgrade and rollback

- Before upgrading, retain a recoverable encrypted copy of the pre-upgrade
  wallet vault. An earlier version may not open a migrated vault; rolling back
  may require restoring that pre-upgrade copy.


<a id="version-1.2.0"></a>
<a id="v1.2.0"></a>
## [1.2.0] - 2026-11-29

### Fixed

- Resolve bundled node configuration templates directly from the packaged app
  resources so a fresh installation can prepare and start its local observer
  without attempting to copy files into the read-only application archive.
- Verify a restored node through the JSON-RPC endpoint configured in its active
  runtime profile instead of assuming port 8080.
- Verify the existing wallet password before adding an imported key to a vault.
- Keep the Electron main window on the app entry, verify the sender frame
  before privileged IPC, and run the renderer in the sandbox.
- Keep free mana previews unsigned and warn before confirming a send or burn
  that will submit signed estimates to the selected RPC server.
- Limit legacy blockchain restore to the expected data directories and check
  restore paths before replacing local data.
- Authenticate remote legacy blockchain backups with a trusted signed
  manifest over HTTPS, verify the archive used for extraction, and isolate
  overlapping restores. Save legacy URLs per network in Settings > Backup
  and migrate the former backup default on mainnet.
- Isolate exported bootstrap objects from private storage and require an
  Ed25519-signed plan for publication.
- Keep the current bootstrap snapshot readable until its replacement is verified
  and include the observer config in the signed export when the source omits it.
- Validate fetched contract ABI data before caching and use bundled core ABIs
  from application resources rather than the process working directory.
- Preserve zero-decimal token balances when the protobuf response omits its
  default scalar value.

### Changed

- Promoted the completed 1.2.0 development track to a stable Apple Silicon
  release after the 1.1.1 macOS distribution patch.


<a id="version-1.1.1"></a>
<a id="v1.1.1"></a>
## [1.1.1] - 2026-07-19

### Fixed

- Rebuilt the Apple Silicon distribution with a Developer ID Application
  signature and Apple notarization so a verified GitHub release opens through
  Gatekeeper without the misleading macOS "damaged" warning produced by the
  unsigned 1.1.0 package.
- Hardened the release packaging command so it requires both a Developer ID
  Application identity and notarization credentials, then verifies the app
  signature, Gatekeeper assessment, stapled notarization tickets, and DMG
  integrity before the package can be published.
- Restricted the GitHub-hosted unsigned packaging workflow to manual package
  verification. It no longer runs on release tags or publishes unsigned DMGs
  as stable GitHub releases.

### Validation

- Apple accepted the application bundle and the completed DMG for
  notarization. Both carry stapled tickets, pass strict code-signature checks,
  and are accepted by Gatekeeper as `Notarized Developer ID` artifacts. The
  final DMG also passes `hdiutil` integrity verification.


<a id="version-1.1.0"></a>
<a id="v1.1.0"></a>
## [1.1.0] - 2026-07-12

### Changed

- The native `teleno_node` runtime moved to its own repository,
  [koinos/teleno](https://github.com/koinos/teleno), and is now consumed as
  the `node/teleno-node` git submodule. The node C++ source, native build
  scripts, node config templates, Dockerfile and container workflow, and the
  Teleno Node CLI manual live in that repository; the Koinos One manual keeps
  a pointer page. The native runtime is versioned independently through the
  submodule's `VERSION` file (currently 1.1.0) with `teleno-node-v<version>`
  release tags, and the packaged build identity records the exact native
  version, release tag, and SHA-256. Clone with `--recurse-submodules` or run
  `git submodule update --init node/teleno-node` before building the native
  node. The container image is now published as `ghcr.io/koinos/teleno`.
- Multi-node, fleet, and remote-management strategy documentation moved to the
  separate [Koinos Node Manager](https://github.com/pgarciagon/koinos-node-manager)
  product. Koinos One remains focused on installing and operating one primary
  local Teleno node, while shared runtime contracts may be reused by both
  products.
- Public documentation now consistently presents Koinos One and Teleno as a
  community-driven experimental implementation. The legacy microservice node
  remains the independent protocol-compatibility reference.
- Release and CI workflows now run on Node.js 22, initialize the Teleno
  submodule, install MkDocs for strict manual builds, and support manual package
  verification runs before a release tag is published.
- Application and frontend dependencies received their tested minor and patch
  updates; Dependabot is constrained from introducing unreviewed npm major
  upgrades into the release track.

### Added
- Explorer rows for blocks produced by your configured producer address are
  now highlighted with an accent border and a "My producer" badge, so your own
  blocks stand out while watching the chain.

- Backup and restore progress is now visible from anywhere in the app: the
  footer status pill shows the operation (restoring, verifying or creating a
  backup) with percentage, transfer speed, ETA and a progress bar while it
  runs, instead of showing "Stopped". The Node tab also shows an explanatory
  banner while a backup operation is running, since node controls, presets and
  data actions stay locked until it finishes, and preset cards are now visibly
  dimmed while locked.

- Settings > Build information now shows the native `teleno_node` version. The
  packaged build identity captures the binary's reported version (parsed from
  `teleno_node --version`) alongside its name and SHA-256.

- Aligned the native `teleno_node` semantic version with the app development
  track (0.1.0 -> 1.1.0). Native build identity remains
  `<version>+<git-commit>[-dirty]`.

- Added `koinos_state_delta_replay_audit`, an offline native binary that opens a
  restored unified block store read-only and validates historical receipt state
  delta Merkle roots without using peers or node services. The auditor now reports a live terminal
  progress bar with percentage, height, throughput, and ETA, and writes a
  persistent audit log file by default under the scratch state directory. It
  also builds a reusable local height index so full-history audits do not depend
  on expensive head-anchored block range traversal before visible replay
  progress starts. The auditor uses asynchronous writes for the rebuildable
  scratch state DB by default, avoiding a full disk sync per replayed block, and
  still offers `--sync-scratch-writes` for conservative durability testing. For
  the default replay path, it now builds a bucketed append-only flat-file
  header/receipt journal and computes each receipt delta Merkle root directly
  from the serialized entries, avoiding per-block random reads from the source
  block store, per-block random reads inside the journal, RocksDB journal
  compaction stalls, and a full scratch state DB rebuild while preserving
  parent-root and receipt-root validation. The older height-index/source-DB
  replay path remains available with `--state-db-replay`.

### Validation

- Completed the mainnet producer milestone: the monolithic `teleno_node`,
  operated through Koinos One, synchronized on mainnet and produced blocks that
  were accepted by the public network. This closes the former mainnet producer
  sign-off gate; continued soak testing and legacy/Teleno comparison remain
  normal release-hardening activities rather than blockers for this release.
  The sanitized evidence boundary is recorded in
  `docs/current/monolith/MAINNET_PRODUCTION_VALIDATION.md`.

### Fixed

- The block detail now shows block-level receipt events (producer reward
  mint, burn accounting and similar). Most Koinos mainnet blocks carry no
  transactions, so the detail previously looked completely empty even though
  every block emits events in its receipt.
- Fixed the Explorer freezing: opening a block's detail (in the list or by
  clicking a block in the 3D view) paused the whole block feed, so new blocks
  stopped advancing everywhere. The feed now keeps polling with a detail
  open; the selection clears automatically when its block scrolls out of the
  visible window, and clicking a block in the 3D view now jumps to the list
  view where the detail actually renders.

- When the selected profile enables mainnet block production but no producer
  address is configured, the Node tab now disables Start and Restart up front
  and shows a persistent notice explaining why, with a shortcut to the
  Producer tab. Previously Start appeared clickable, failed its preflight, and
  the error message could disappear on the next action.

- Made the Producer tab much faster to activate. The producer overview used to
  page through roughly a full day of blocks (~28,800) over RPC on every
  refresh to compute 24h producer activity, which could take around ten
  seconds. The scan result is now cached: reused as-is for two minutes,
  extended incrementally (only newly produced blocks) for up to thirty
  minutes, and fully rescanned after that. External KOIN price lookups now
  carry five-second timeouts and a sixty-second cache.

- Fixed a circular deadlock that could make a mainnet producer impossible to
  start: the start gate requires `block_producer.producer` in the runtime
  config, but the Producer tab told the user to start the node once to create
  the local producer key. The Producer tab now offers a "Create local producer
  key" action that writes the same WIF key file the node would create,
  unblocking registration and producer startup without starting the node
  first. Also fixed the Producer overview mislabeling a manually selected
  address as "runtime config" when the config did not actually contain it.

- Fixed several look-and-feel inconsistencies left over from an earlier dark
  theme: primary and danger buttons, Settings/Wallet form labels, wallet
  activity badges, error pills, and inline error text used light-on-light
  colors that were hard to read; footer status pills and the node runtime tag
  rendered as isolated dark chips inside the light UI; and the Explorer block
  detail dialog fell back to a dark navy card because its CSS variables were
  never defined. All of these now use the app's design tokens (assistant
  palette, system success/danger colors, soft shadows).

### Changed

- The experimental 3D Explorer was moved off `main` into the `3d_explorer`
  branch while it matures. The Explorer keeps its list view; the block feed
  and block-detail improvements developed alongside it (near-realtime
  polling, block-level receipt events) stay in the app.
- The Explorer now polls every second by default (previously every three
  seconds), so new blocks appear in near real time. Polling became much
  cheaper at the same time: each tick only fetches the chain head, and block
  bodies are downloaded just for heights newer than the rows already shown
  (with a full refetch on gaps or reorgs). Stored settings still using the old
  3-second default are migrated to the new default; the interval remains
  configurable in Settings.
- The Explorer and Dashboard now highlight the active producer address (as
  shown in the Producer tab), not only the address already saved in the
  runtime config, and the Dashboard producers ranking marks your row with the
  same persistent accent and "My producer" badge.

- When one Explorer refresh brings several new blocks at once, they are now
  revealed one at a time (oldest first, evenly spaced within the poll window)
  so the list ticks like a live feed instead of jumping by two or three rows.

- New blocks in the Explorer now slide in smoothly: fresh rows grow into place
  with a short ease-out animation on top of the existing highlight flash,
  instead of appearing instantly. The animation is disabled when the OS
  requests reduced motion.

- Node Settings config editor: removed the "Ignored legacy settings" banner
  (legacy keys such as `global.amqp` are still preserved untouched on save),
  and all config sections now start collapsed, including `global`.
- Renamed the Wallet account action "Set Producer" to "Set as producer". When
  the active account is already the configured producer address, the button is
  replaced by a passive "Producer" badge instead of offering a redundant
  action.

- Simplified the Node presets section to a single Apply action. Apply now only
  pre-activates the preset (network, base directory, profiles and component
  selection) without starting or reconciling the node; use Start node when
  ready. The previous two-button Use profile / Apply split started services
  immediately and could collide with the producer start gate.

- Added a Producer tab notice when recent blocks show the configured producer
  address is active on-chain but the local installation has not created or
  registered the matching producer key yet.
- Parallelized the state delta replay auditor's default journal replay: record
  decoding and per-block delta Merkle hashing now run on all CPU cores one
  journal bucket at a time, with only the cheap parent-root chain validation
  kept sequential. Journaled receipts are also pruned to the fields the audit
  consumes (id, height, state Merkle root, and state delta entries), shrinking
  the journal and speeding up bucket loads.
- Pipelined the state delta replay auditor's journal build: a reader thread
  streams the source block store with 16 MiB readahead while parser threads
  decode and encode records in parallel and the main thread writes bucket
  files, instead of doing scan, parse, encode, and write serially on one core.
- Progress rate and ETA for the auditor now use an exponentially smoothed
  recent-window throughput instead of the cumulative average, so ETA no longer
  grows without bound when early progress was faster than steady-state disk
  throughput.

### Fixed

- Fixed external source-code links in the Documentation tab so they open in the
  system browser instead of navigating the embedded manual iframe to a blank
  page.
- Hardened RocksDB state DB commits so object deletes, tombstones, and metadata
  write through the same synced batch as object puts.
- Fixed a state delta replay auditor journal build bug where `--to-height`
  prefix audits could stop the source scan as soon as every height had one
  candidate. Because the scan is in block id order, that early stop could drop
  the canonical block for a height that a fork candidate had already covered,
  causing replay to fail with a spurious missing-parent error. New journals
  record a full-source-scan marker, and prefix journals built by earlier
  versions (which may be missing candidates) are detected and rebuilt
  automatically instead of being reused.
- Fixed state delta replay auditor canonical block selection at forks. Forward
  greedy parent chaining could follow an orphan when fork siblings share a
  parent (mainnet history holds ~4.2M fork candidates) and abort one height
  later with a spurious missing-parent error. Replay now resolves the canonical
  chain backward from the known head block id, where each parent pointer
  uniquely selects the block below, and validates the state root chain against
  a genesis zero-hash anchor.
- The state delta replay auditor now inventories historical state-root
  anomalies instead of aborting on the first one. Blocks produced under the
  old normal-remove semantics committed state roots that exclude some recorded
  entries (transient tombstones, observed on mainnet at height 32,789,377, and
  no-op puts); the auditor searches recorded-entry subsets for the exact
  omission that reproduces the consensus root and counts matches in
  `legacy_dropped_tombstone_blocks`/`legacy_dropped_tombstones`/
  `legacy_dropped_puts`. Mismatches no subset explains (observed at height
  30,504,202, likely a receipt that lost an entry consensus included) are
  logged with full forensics and counted in `unexplained_mismatch_blocks`; the
  audit completes the full inventory and exits with status 2 and a
  "completed with unexplained mismatches" verdict instead of "ok". Direct
  journal replay also supports `--from-height` above genesis now, since the
  backward walk anchors on the audit tip rather than on genesis.


<a id="version-1.0.3"></a>
<a id="v1.0.3"></a>
## [1.0.3] - 2026-07-02

### Changed

- Started the next post-`1.0.2` feature track on version `1.0.3` so assistant,
  wallet safety, documentation, and release-preparation changes are tracked
  together before the next release.
- Documented the release-branch policy in project memory: after a release,
  continue user-facing work on a feature branch with the next intended SemVer
  version, keep the changelog and docs current there, and merge/tag/package
  only when the user asks to release it.
- Documented that first-run assistant surfaces must stay compact and guided,
  without raw command output, JSON payloads, expert logs, or debug panels.
- Added an explicit assistant restore choice to skip public backup restore and
  sync from seed peers when the user prefers the slower, backup-free trust path.
- Added assistant detection for existing local node data in the selected data
  folder, with a keep-local-copy option and age comparison against the public
  backup before restore.
- Improved the assistant wallet step so returning after wallet creation asks
  whether to keep the current wallet, create a new one, or import an existing
  wallet.
- Improved Node preset reporting so the active preset reflects the running
  monolith feature flags and a selected-but-not-applied producer preset is shown
  as pending instead of active.
- Changed first-run setup detection so completed setup survives DMG reinstalls
  and app updates, with a Settings action to intentionally run the assistant
  again.
- Updated node startup so the selected monolith preset is applied before
  launch; selecting Mainnet Producer now attempts producer features instead of
  silently reusing stale observer feature flags.
- Updated the app and embedded manual visual style toward the first-run
  assistant palette, with lighter operational surfaces, calmer purple accents,
  and more consistent Documentation tab styling.
- Expanded the rendered MkDocs manual with Koinos protocol, monolith
  architecture, and service-coverage deeper reference pages.
- Removed the Authoring Prompts section from the public manual while keeping
  the internal prompt files excluded from the generated static site.
- Converted manual references to other manual pages into MkDocs links and
  converted repository source references to official GitHub links.
- Documented the one-click local node and agent strategy as backlog product
  planning material.

### Fixed

- Fixed Wallet Send and Burn defaults so the receiver account always starts as
  the active wallet account, not a producer address or stale account from a
  previous operation.
- Hid raw wallet action output from the assistant wallet step after wallet
  creation so the setup flow remains simple.
- Added regression coverage for wallet action receiver defaults.
- Fixed failed preset apply attempts so they no longer persist the requested
  profile when the runtime preflight rejects the change.
- Fixed first-run assistant detection so replacing the packaged app no longer
  looks like a clean first install when local setup was already completed.
- Fixed the Node Start button so it is disabled while a node is already
  running and directs mode changes through Presets > Apply.
- Fixed running-node public restore failures caused by stale local Backup Admin
  tokens by showing a user-facing recovery message instead of leaking the raw
  unauthorized admin route.
- Hardened native libp2p stream, host, gossip, and disconnect callbacks so
  peer transport exceptions are converted into peer-level errors instead of
  aborting `teleno_node`.
- Added stable P2P identity key handling and regression coverage for generated
  and configured libp2p identities.


<a id="version-1.0.2"></a>
<a id="v1.0.2"></a>
## [1.0.2] - 2026-07-01

### Added

- Added a Documentation tab in Koinos One with the initial manual structure for
  Koinos concepts, the Koinos One user guide, the `teleno_node` CLI guide,
  developer documentation, and reference material.
- Added MkDocs static documentation rendering inside the Documentation tab.
- Added the project changelog to the local rendered Documentation manual, with
  stable anchors for each released version.
- Added footer-version navigation so clicking the version badge opens the
  Documentation tab at the matching local changelog entry.
- Added macOS menu bar background mode, enabled by default on macOS and
  configurable from Settings.
- Added a macOS template Koinos cube tray icon, sanitized status menu, and
  menu actions to show Koinos One, stop the managed node, and quit safely.
- Added menu-bar-only hidden-window behavior on macOS: while backgrounded, the
  Dock icon is hidden and is restored when the app window is shown.
- Added first-run assistant refinements for the welcome, data-folder, public
  backup restore, progress, and previous-step flows.

### Changed

- Updated Settings copy to explain that background mode hides both the window
  and Dock icon while managed node services can continue from the menu bar.
- Updated release documentation so creating a release requires a version bump,
  changelog update, and rendered manual changelog entry.
- Improved the first-run assistant by keeping testnet setup out of the default
  first-install path and making public backup restore terminology consistent.

### Fixed

- Fixed MkDocs side-navigation links opening the Koinos One app recursively
  inside the Documentation tab.
- Improved the Documentation tab layout so rendered MkDocs pages use more of
  the app window and center better on wide screens.
- Fixed the macOS tray asset so it is a transparent template mark instead of a
  filled square in the upper-right menu bar.
- Fixed first-run restore visibility so the assistant can reuse the same
  restore progress surface as the main app.


<a id="version-1.0.1"></a>
<a id="v1.0.1"></a>
## [1.0.1] - 2026-06-30

### Added

- Added native restore staging progress so public bootstrap restores report live file and byte progress after download.
- Added a safe **Stop restore** action for in-progress backup restores. Cancelled restores preserve staging data and do not activate a partial database.
- Added recovery handling for stale `restore-staging.partial` directories. A retry can clear only the stale staging folder and keeps the node database, config, wallet data, and producer data untouched.
- Added disabled-control tooltips in the Node and Wallet screens so operators can see why an action is unavailable.

### Changed

- Improved the simple backup restore UI with clearer phases, realistic progress text, safer cancelled-state handling, and readable failure messages.
- Simplified wallet recovery visibility so import, create, and delete recovery actions appear only after an unlock attempt fails.
- Refined Settings and backup path copy to make the selected Base Data Folder the default source for local backup paths.

### Fixed

- Fixed restore progress that could appear stalled at the end of download while native staging continued.
- Fixed restore cancellation being treated as an error in the renderer.
- Fixed backup helper commands being detected as an external `teleno_node` process conflict.
- Fixed low-contrast wallet warning text and several disabled wallet button states.
- Fixed release build metadata so a clean source tree is reported as clean instead of unknown.


<a id="version-0.10.1"></a>
<a id="v0.10.1"></a>
## [0.10.1] - 2026-03-29

### Added

- Auto-enable `verify-blocks` on merkle mismatch: when chain stalls with `verify-blocks: false`, it is automatically enabled and chain restarted.
- Auto-disable `verify-blocks` when chain catches up (gap ≤ 50 blocks) for performance.
- P2P auto-restart when 0 peers detected during sync gap (after 2 consecutive checks).
- Smart wallet RPC selection: wallet uses local node only when synced, falls back to public RPC otherwise.
- Copy address button next to the wallet account selector.
- Tokens/Security subtab navigation restored in the wallet panel.
- Wallet command result text box restored (shows transaction output).

### Changed

- Compact wallet portfolio card (max-width 420px) with Send/Burn buttons inside.
- Reduced chain stall detection threshold from 3 to 2 checks (~2 min instead of 3 min).

### Fixed

- Fixed auto-restart timer never firing: the 60s `setInterval` was destroyed and recreated every 3s by React due to frequently-changing useEffect dependencies. Moved reactive values to refs.
- Fixed auto-restart state (stall count, peer count) resetting on every React re-render by using `useRef`.
- Fixed wallet balance not updating after transactions when local node is behind (now queries the same RPC used for the transaction).


<a id="version-0.9.0"></a>
<a id="v0.9.0"></a>
## [0.9.0] - 2026-03-11

### Added

- Added a new `Dashboard` tab with `Producers`, `Peers`, and `Forecast` subtabs for live node visibility.
- Added configurable dashboard producer window and refresh intervals in Settings.
- Added a redesigned wallet workflow with empty, locked, and unlocked states.
- Added wallet creation from a generated seed phrase by default, plus import flows for both seed phrase and WIF.
- Added wallet secret viewing with `Show secrets`, including seed phrase, first account, WIF, and key path when available.
- Added wallet session controls for closing and deleting the stored wallet.
- Added free mana support for send and burn operations, aligned with the koinos-wallet and Kondor flow.
- Added a simplified producer setup flow centered on registering the local producer key to the wallet address.
- Added producer deletion/unlink support and recent produced-block tracking for the configured producer only.
- Added a shared panel refactor with dedicated React panel components and Vitest coverage for the new helpers.

### Changed

- Bumped the app from `v0.2.0` to `v0.9.0` as an almost-stable release.
- Extended the `block_producer` profile so it also brings up `jsonrpc` and `contract_meta_store`.
- Moved producer, wallet, and dashboard refresh behavior to asynchronous background polling to avoid blocking the UI.
- Reduced the Producer tab to the essential identity, balance, and latest-produced-block information.
- Simplified Wallet, Producer, Dashboard, and Microservices headers and footer presentation.
- Standardized modal behavior, copy, and visual styling across the application.

### Fixed

- Fixed producer overview failures caused by local and public RPC timeouts by improving fallback behavior.
- Fixed producer setup hint flicker caused by transient wallet-balance loading states.
- Fixed the renderer black-screen crash caused by producer setup state initialization order.
- Fixed wallet balance refresh flicker and modal error visibility issues.
- Fixed multiple producer and wallet UI inconsistencies around button labels, modal layout, and state transitions.

# Private-hub startup and paging performance — updated 12 November 2026

The opening sections record the 18 October baseline. Later dated sections record subsequent experiments, their checkout identities and limitations.

## Scope and reproduction

Measurements use generated, already activated encrypted hubs with 1,000, 10,000 and 100,000 videos. No personal hubs or original media were read. The source checkout is `.`, branch `private-hubs`, based on commit `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, with the uncommitted recovery-opening changes from 9 October and the opening and gallery corrections below. Origin is `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`; `vha.releaseWorktree=false`.

Run the following from that checkout:

```sh
npm run benchmark:private-startup -- before
npm run benchmark:private-startup -- after tmp/private-startup-stage/before-epl2cK/fixtures.json
npm run benchmark:private-startup:native
```

The Node benchmark prints its generated fixture manifest; substitute that path when comparing a later change. It records source hashes and uses a fresh worker for each catalogue size and configuration, followed by five repeated unlocks. It profiles the real session, store, native lease and encryption routines through test-only wrappers. Nested timings overlap: JSON parsing is part of schema validation, and password derivation is part of opening the store. Do not add these nested intervals together. The no-recovery-callback case is a diagnostic comparison only; the application keeps reviewed recovery enabled.

The native benchmark launches the workspace Electron runtime in disposable workspace profiles and loads the real private browser, preload, IPC, store and gallery. Each size uses two fresh Electron processes, each with an initial open and a reopened hub in a fresh private browser session. The catalogue has real-shaped synthetic metadata; the first two pages have 96 encrypted 256 × 144 JPEG thumbnails, each about 6.3 KiB. A test-only copy of the gallery script measures card insertion, image load and visible image decoding. Fifteen images are visible in the 1200 × 800 window. Two animation frames after decoding provide a paint opportunity, not proof of pixels reaching the display.

Native timings start at the session unlock call. They exclude Electron bootstrap, source transpilation/module loading, folder selection, password entry and the ordinary-to-private application transition. Gallery list timing minus its fresh catalogue read bounds row preparation, filtering, selection and related bookkeeping; it is not a CPU sample of one function. Private custom-scheme Resource Timing entries were unavailable, so the interval after card insertion combines request delivery, image decoding and rendering rather than separating those costs precisely. Response-construction timers also do not measure the complete body-consumer lifetime.

The host is an Apple M2 Pro, macOS arm64. The Node benchmark uses Node.js 22.23.3. These are fresh-process and repeated-open measurements, **not controlled cold-filesystem-cache measurements**. Fixture creation and earlier cases can warm the OS cache; no global cache eviction was attempted. The native private sessions remain nonpersistent with disk cache disabled, including reopened windows.

## Confirmed costs before correction

| Videos | Node catalogue size | First unlock | Median of five repeated unlocks | Recovery validation pass | Ordinary catalogue read after that pass |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.625 MiB | 303 ms | 280 ms | 4 ms | 4 ms |
| 10,000 | 6.306 MiB | 392 ms | 339 ms | 33 ms | 31 ms |
| 100,000 | 63.628 MiB | 1,142 ms | 1,138 ms | 427 ms | 410 ms |

At 100,000 entries, the recovery pass spent a median 382 ms parsing and validating, including 238 ms in `JSON.parse`. Its bounded file read took 11 ms and authenticated decryption another 11 ms. The second catalogue read repeated essentially the same work. Password derivation remained about 271 ms. The diagnostic case without recovery took 695 ms on repeated opens, compared with 1,138 ms with recovery; the ranges were 688–707 ms and 1,117–1,185 ms respectively. The difference is dominated by duplicated parsing and validation, not slow storage or image decoding. At 1,000 entries the observed ranges overlap, so no meaningful small-catalogue improvement is established by that comparison.

The native 100,000-entry catalogue is 65.851 MiB. Before correction, the two fresh-process measurements took 1,039–1,071 ms to unlock, then 2,083–2,125 ms to show decoded visible thumbnails and provide a paint opportunity. Initial gallery list handling took 1,852–1,894 ms: 339–385 ms for its fresh catalogue read and 1,467–1,554 ms for preparing/selecting rows. The gallery prepares every catalogue row before returning the first page of 48 cards, including capability tokens, metadata revisions, media URLs and location checks.

After the cards appeared, the first image loaded about 9 ms later; visible decoding plus the paint opportunity finished about 57–61 ms after card insertion. Page two took about 58 ms, with roughly 4 ms in list handling. A new private window pays the initial row-preparation cost again; paging in the existing window reuses its projected rows. Initial startup and later paging therefore have different dominant costs.

## First correction: healthy opening

Healthy password opening now consumes the authenticated, parsed primary catalogue produced by the completed recovery transaction. It does not immediately read and parse that same primary a second time. The store's queue, native lease, bounded no-follow reads, identity checks, authentication, descriptor cleanup and final lifetime checks remain unchanged. The password derivation parameters are unchanged.

Only the successful `not-needed` recovery outcome can return this local projection. A backup projection is dropped before waiting for confirmation; cancellation, errors and other outcomes cannot return it. Successful recovery still performs the normal fresh read, and gallery entry still reads current storage. There is no persistent catalogue cache, earlier snapshot reuse, new renderer authority or change to private-session caching.

At this stage, synchronous preparation of all gallery rows remained the large-catalogue bottleneck. The healthy-opening correction did not change gallery semantics. The subsequent gallery correction is recorded below.

## Results after correction

The Node run reused the same encrypted fixtures. The native run used a new isolated fixture with matching catalogue and JPEG byte counts, the same metadata shape and same-length random canaries. Benchmarks ran sequentially without concurrent builds or regression suites. Timings are observations on this machine, not general latency guarantees.

| Videos | Node first unlock before → after | Node repeated median before → after |
| ---: | ---: | ---: |
| 1,000 | 303 → 303 ms | 280 → 278 ms |
| 10,000 | 392 → 338 ms | 339 → 311 ms |
| 100,000 | 1,142 → 760 ms | 1,138 → 729 ms |

The 100,000-entry repeated unlock improved by **410 ms (36%)**. After correction its five repeats ranged from 713 to 769 ms, versus 1,117–1,185 ms before. The retained validation pass stayed near 431 ms and password derivation near 270 ms. Exactly one catalogue read, decryption and parse remained; the former second pass was absent. The diagnostic no-recovery baseline remained near 695–696 ms. The small-catalogue difference is within observed variation.

The actual browser test used Electron 42.11.1 on the same Apple M2 Pro. Its 100,000-entry fresh-process ranges were:

| Native stage | Before | After |
| --- | ---: | ---: |
| Session unlock | 1,039–1,071 ms | 776–803 ms |
| Gallery after unlocking, through visible images and paint opportunity | 2,083–2,125 ms | 2,107–2,178 ms |
| Combined unlock and gallery | 3,122–3,196 ms | 2,911–2,954 ms |
| Initial gallery row preparation and selection | 1,467–1,554 ms | 1,565–1,633 ms |
| Later page | About 58 ms | About 58 ms |

Native unlock improved by about **25%**; the combined interval improved by about **7%** across these two samples per version. Gallery code was unchanged and no gallery-stage improvement is established. Fresh-browser reopening also improved in unlock time but retained the gallery preparation cost. The 1,000-entry native case had a noisy after-run outlier, so these results do not establish a universal startup improvement or a small-catalogue speedup.

Both native runs confirmed fresh nonpersistent sessions, zero private disk-cache bytes, no ordinary-session media requests and successful cleanup. Each scanned 447 profile/encrypted-fixture files without finding the configured password or private canary in UTF-8 or UTF-16LE. These scans do not cover OS diagnostics, swap, arbitrary transformations or original media privacy.

## Verification and evidence

**177 targeted tests passed**, including nine new regressions for one-pass healthy opening, subsequent fresh reads, revocation, clean cancellation and uncertain descriptor cleanup. Existing recovery, session, opening coordinator, workspace, password and synthetic Touch ID regression suites passed. TypeScript, persistence-test types, lint, benchmark syntax and whitespace checks passed. An independent review found no blocking issue. The full private-hub suite was not rerun.

Evidence remains beneath `tmp/private-startup-stage`:

- `before-epl2cK/results.json` and `source-sha256.json`: Node baseline, source identity and fixtures.
- `after-medmzP/results.json` and `node-comparison.json`: same-fixture comparison.
- `native-before.log`: original native observations; fixture `tmp/private-startup-native-41RqPu`.
- `native-after.log`: native comparison, source hashes and runtime metadata; fixture `tmp/private-startup-native-ljdb6u`.
- `regression.log`, `check.log` and `test-types.log`: broader checks. The focused adapter/session logs are in `tmp/private-catalogue-startup-stage`.

## Second correction: gallery preparation

Before changing gallery preparation, all eight production source hashes in the saved native comparison were checked against the current checkout and matched. The earlier run's **after** measurements therefore form this stage's baseline. A separate instrumented 100,000-entry run attributed first-page work to 100,000 complete editing revisions, 200,048 random-token calls, 400,000 media URLs and 300,000 source-location projections. Those helpers ran for every video before returning 48 cards. The same work was absent on page two. Instrumented helper timings overlap and include wrapper overhead; uninstrumented runs provide the latency comparison.

Initial preparation now keeps bounded list/search/sort metadata, validated hashes, original catalogue indices and identity digests. It issues thumbnails only for requested pages. Selecting a video performs the existing fresh catalogue read and identity check before creating detailed notes, full editing revisions, other preview URLs and action eligibility. A card alone cannot authorize a write, original-video playback, regeneration, refresh or thumbnail replacement. Cached rows hold no raw image records or source paths. All live-row hashes and the active-row limit are checked before the first page is returned, including offscreen entries.

Preparation yields every 512 catalogue entries and checks the current private lifetime around those yields. Revocation immediately clears issued authority; disposal waits for abandoned preparation before ordinary restoration. This does not make JSON parsing or an unusually large individual row interruptible. The encrypted format, password derivation, source access, media protocol and isolated nonpersistent sessions are unchanged.

Optional benchmark modes are `THEATRUM_STARTUP_PROFILE_GALLERY=1` for helper attribution and `THEATRUM_STARTUP_DETAILS=1` for one selected-video observation after the first two pages. Detail observation uses the real UI and verifies its title and editable notes after one fresh catalogue read. It does not alter the earlier page measurements; no before-change selected-detail comparator was recorded.

### Gallery results

Two fresh Electron processes per size produced the following uninstrumented first-open ranges. The after run selected a video only after recording startup and page two. Reopened results from that run are diagnostic because the extra detail read changes the work preceding reopening.

| Videos | Preparation/selection before → after | Gallery after unlock before → after |
| ---: | ---: | ---: |
| 1,000 | 31–33 → 5 ms | 297–513 → 256–480 ms |
| 10,000 | 169–170 → 41–42 ms | 454–465 → 333–341 ms |
| 100,000 | 1,565–1,633 → 300–304 ms | 2,107–2,178 → 839–894 ms |

At 100,000 entries, preparation improved by about **81%**. Combined unlock through decoded visible thumbnails and a paint opportunity fell from **2.91–2.95 to 1.60–1.69 seconds**, about **44%** using sample means. Later-page display stayed near **58 ms**; its list handler took about 3 ms. The overlapping small-catalogue ranges do not establish a general small-catalogue startup speedup. Password opening itself was unchanged in this stage.

A further 100,000-entry run matched the baseline options exactly, with profiling and detail observation both disabled. This also provides a comparable reopening sequence, without an extra detail read before closing:

| Native stage | Before | After, matching options |
| --- | ---: | ---: |
| Initial preparation/selection | 1,565–1,633 ms | 289–297 ms |
| Gallery after unlock | 2,107–2,178 ms | 804–816 ms |
| Combined unlock and gallery | 2,911–2,954 ms | 1,580–1,596 ms |
| Reopened preparation/selection | 1,544–1,626 ms | 277–282 ms |
| Reopened gallery after unlock | 1,975–2,103 ms | 708–722 ms |
| Reopened combined unlock and gallery | 2,740–2,884 ms | 1,483–1,497 ms |

The matching fresh-process comparison improves the combined interval by about **46%** using sample means. Later pages remained about 58 ms. These are two samples per configuration on this machine, with uncontrolled OS caches, not a latency guarantee or a cold-storage comparison.

The separate attribution run confirmed the initial list now creates **48 thumbnail URLs and 96 random tokens** (one ID and one preview key per card), with no full editing revisions, metadata-editability checks or source-location projections. Page two issues the same bounded set for its new cards. Selected details still prepare one full revision, four preview URLs and three source-location projections after their fresh catalogue read. In the uninstrumented 100,000-entry fresh processes, that selection took **391–433 ms** through a paint opportunity: **272–292 ms** for the catalogue read and **99–117 ms** for the remaining handler work. This is a current latency observation, not a before/after detail improvement.

The all-size comparison, separate after profile and matching-options large-catalogue run scanned 447, 126 and 149 fixture/profile files respectively without finding their configured plaintext canaries. They verified fresh nonpersistent sessions, zero private disk-cache bytes and zero ordinary-session media requests. Scans remain limited to the configured canaries and inspected files; they do not cover OS diagnostics or swap.

Evidence is in `tmp/private-gallery-preparation-stage`: `baseline-source-comparison.json`, `baseline-summary.json`, `profile-before.log`, `native-after.log`, `profile-after.log` and `performance-comparison.json`. The gallery source SHA-256 after this correction is `5313ef4f8189ff96ee528fadf4d3ee2bb90446d14b326ef074d94020b67d68b1`.

Near-limit 256 MiB catalogues, very long metadata fields, several source locations per entry, Linux, larger image dimensions, rapid paging, original/clip playback and peak memory remain unmeasured here. The next section measures cold encrypted-file data pages; whole-machine cold starts and storage-device caches remain outside the experiment.

## Cold encrypted-file data cache — 12 October 2026

This experiment distinguishes a fresh application process from cold file-data pages. It uses only newly generated encrypted hubs beneath the workspace. It does not purge system-wide caches, create memory pressure, reboot, access personal hubs or change production reads.

The macOS-only helper `bin/private-startup-cache.c` opens marked synthetic fixtures through descriptors, rejects linked files or directories, bounds file count and bytes, and maps files read-only. It applies `msync(MS_SYNC | MS_INVALIDATE)` to evict the selected fixture's data pages and uses `mincore` to inspect residency. Apple documents these operations in [msync(2)](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/msync.2.html) and [mincore(2)](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/mincore.2.html). A fresh helper process verifies residency after the cache operation, immediately before unlocking.

The method was checked empirically with a 64 MiB generated file and 16 KiB pages. A normal read made all 4,096 pages resident. Eviction reduced that to zero; two new processes confirmed zero residency. Reading again restored all 4,096 pages, also confirmed by a new process. A second eviction and inspection again reported zero. File size and SHA-256 remained unchanged. Twelve invalid-target cases were rejected, including symbolic links, hard links, traversal, duplicates, unmarked roots, missing files and oversized files; an invalid second target prevented any cache operation on the valid first target. Evidence is in `tmp/private-cold-cache-stage/method-results.json` and `method-validation.json`.

Cold and warm trials use the same encrypted fixture at each size, fresh Electron processes and fresh nonpersistent private sessions. A warm trial explicitly reads all selected encrypted files and verifies full residency. Three paired repetitions alternate C/W, W/C, C/W to reduce fixed-order bias. Unlock is allowed to warm the catalogue naturally; no eviction occurs while the hub is open. Additional inspections after unlock and before page two show the remaining cache state. Same-process reopening is measured separately with no cache manipulation, so it includes runtime warming as well as previously read file pages.

Cache preparation and inspections are excluded from unlock/gallery timing. The inspection before page two can allow earlier preview requests to settle, so later-page comparisons are within this experiment rather than against earlier runs without those checkpoints. Preview residency is reported across all 96 preview files; it does not identify exact second-page images. Nonresident file-data pages do not establish cold filesystem metadata, OS/application code pages, APFS internals or SSD/controller caches. This is not a cold-boot benchmark.

Separate attribution runs enable `THEATRUM_STARTUP_STAGES=1`. They time real bounded reads, authenticated decryption, catalogue parsing/schema checks and password unlocking in the main process without changing those operations. Bounded-read timing includes allocation, filesystem identity checks and descriptor cleanup, including failed attempts to read optional absent records. It is not a measurement of physical device time. Password unlocking includes derivation and header authentication. Nested or concurrent durations must not be added together as elapsed time. These wrappers are disabled in the primary cold/warm comparison.

Reproduce from `.`:

```sh
mkdir -p tmp/private-cold-cache-stage/temp
clang -std=c11 -D_DARWIN_C_SOURCE -Wall -Wextra -Werror -O2 bin/private-startup-cache.c -o tmp/private-cold-cache-stage/private-startup-cache
THEATRUM_STARTUP_CACHE=paired THEATRUM_STARTUP_SIZES=10000,100000 THEATRUM_STARTUP_REPETITIONS=3 TMPDIR="$PWD/tmp/private-cold-cache-stage/temp" npm run benchmark:private-startup:native
THEATRUM_STARTUP_CACHE=paired THEATRUM_STARTUP_SIZES=100000 THEATRUM_STARTUP_REPETITIONS=1 THEATRUM_STARTUP_STAGES=1 TMPDIR="$PWD/tmp/private-cold-cache-stage/temp" npm run benchmark:private-startup:native
```

### Cold/warm results

The primary run completed 12 fresh Electron processes: three cold/warm pairs each at 10,000 and 100,000 entries, plus a natural reopening in every process. All eight measured production source hashes match the preceding gallery-preparation run. No production code was changed for this experiment. The Apple M2 Pro host has 16 GiB RAM and used Electron 42.11.1; no builds or heavy test suites ran concurrently.

| Videos / initial file-data state | Unlock range | Gallery after unlock range | Combined range | Combined median |
| --- | ---: | ---: | ---: | ---: |
| 10,000 / cold | 482–517 ms | 321–420 ms | 803–937 ms | 851 ms |
| 10,000 / warm | 483–484 ms | 334–336 ms | 817–820 ms | 818 ms |
| 100,000 / cold | 770–790 ms | 782–812 ms | 1,551–1,602 ms | 1,577 ms |
| 100,000 / warm | 759–773 ms | 781–808 ms | 1,554–1,574 ms | 1,555 ms |

At 100,000 entries the paired cold-minus-warm combined differences were +22, +28 and −3 ms. **No large additional file-data-cache penalty was observed in these three pairs.** This small sample does not establish statistical equivalence or predict other storage hardware. The 10,000-entry cold run varied more, particularly its first trial; the paired differences were +120, +33 and −17 ms. These observations do not establish a consistent small-catalogue penalty.

Before every 100,000-entry cold unlock, a fresh helper confirmed **0 of 4,313 pages resident**, versus **4,313 of 4,313** for warm trials. After cold unlock, all 4,215 catalogue pages were resident and all 96 preview pages remained nonresident. Before page two, 20 of those 96 preview pages were resident. Warm trials retained all 96. The 10,000-entry fixture showed the same preview pattern, with 419 catalogue pages and 517 total pages. The remaining two pages contain the encrypted activation record and header. Catalogue plaintext sizes were 6,855,232 and 69,050,232 bytes; preview dimensions and metadata shape matched the preceding gallery experiment.

For 100,000 entries, initial gallery preparation/selection took 282–297 ms cold and 275–299 ms warm. Its fresh catalogue read took 277–314 ms and 280–305 ms respectively, with the catalogue already naturally warmed by unlock. After card insertion, the first image loaded in 7.7–8.7 ms cold versus 8.0–8.6 ms warm. Visible decoding completed in 34–39 versus 39–44 ms, and the two-frame paint opportunity in 43–52 versus 50–54 ms. These overlapping stages do not isolate physical file access from decryption, decoding or browser scheduling.

Page two took 50–51 ms for initially cold 100,000-entry trials and 58–59 ms for initially warm trials. The 10,000-entry ranges were 44–65 and 53–61 ms. The ordering is consistent with scheduling variation, not evidence that cold reads improve paging. Natural reopening took 1,429–1,455 ms combined at 100,000 entries and 710–722 ms at 10,000. Reopening uses a fresh isolated browser session but retains the main process and its runtime state; it is a separate observation from a fresh-process warm trial.

At 100,000 entries the excluded cache preparation took 10–12 ms for eviction or 15–17 ms for warming. Each excluded residency checkpoint took about 7–9 ms. These checks are measurement overhead, not application startup work.

### Attribution, privacy checks and remaining uncertainty

A separate instrumented 100,000-entry cold/warm pair recorded the following nested unlock stages. It is diagnostic and is not substituted into the primary latency table.

| Unlock stage | Cold | Warm |
| --- | ---: | ---: |
| Four bounded file-read attempts | 26.8 ms | 14.7 ms |
| Password derivation and header authentication | 427.1 ms | 437.1 ms |
| Two authenticated record decryptions | 21.0 ms | 22.0 ms |
| One catalogue parse and schema check | 243.8 ms | 243.3 ms |
| Complete unlock | 766.0 ms | 769.1 ms |

Bounded reads took about 12 ms longer in the cold diagnostic trial. Password derivation, catalogue parsing/schema validation and gallery preparation remain substantially larger costs on this setup. Gallery entry still performs its required fresh catalogue read; its parse/schema stage took 229–239 ms. Later paging performed no catalogue parse. Read-attempt counts include optional missing records, and overlapping timings must not be summed. No new production optimization is justified by the cold-file results; password derivation parameters, authentication, cancellation, source-access protections and private-session isolation remain unchanged.

The first attribution attempt timed out waiting for the initial gallery and produced no completed timing result. Its cause is **unresolved**. Failure-only numeric readiness diagnostics were added to the benchmark, then a reviewed retry completed the cold/warm pair and both natural reopenings. No production change was made between attempts. The failed attempt is retained in `native-attribution.log` and excluded from timing summaries; the retry does not prove the timeout cannot recur.

All 24 measured primary sessions and all four measured sessions in the attribution retry passed the existing nonpersistent-session, cleanup, zero private disk-cache and zero ordinary-session media-request checks. Scans of 484 primary and 150 attribution fixture/profile files found no configured password or plaintext canary in UTF-8 or UTF-16LE. These bounded scans do not establish absence of arbitrary encodings, swap or OS diagnostics. The helper compiled with warnings treated as errors; its page-residency proof, unchanged-content check and 12 invalid-target cases passed. Benchmark syntax, whitespace and final production-source identity checks passed. The production regression suite was not rerun because this stage changes only benchmark tooling and documentation. No app was rebuilt, installed, promoted, committed or pushed.

Evidence is retained under `tmp/private-cold-cache-stage`:

- `results.json`: aggregate evidence, source verification and explicit limits.
- `primary-summary.json`, `delivery-summary.json`, `native-paired.log`: primary timings, residency and image observations; raw fixture results in `tmp/private-startup-native-4j789I/results.json`.
- `attribution-summary.json`, `native-attribution-reviewed.log`: successful diagnostic retry; raw fixture results in `tmp/private-startup-native-eWn9XY/results.json`.
- `native-attribution.log`: unresolved earlier timeout.
- `method-results.json`, `method-validation.json`: residency proof and helper boundary checks.

Whole-machine cold starts, device/controller caches, Linux, near-limit or adversarial catalogues, peak memory, rapid paging, clip seeking and lock latency remain separate work. The next performance investigation should measure memory and responsiveness under those larger workloads without weakening the privacy boundaries.


## Peak memory and rapid paging — 14 October 2026

This experiment uses generated 10,000- and 100,000-entry encrypted hubs on the same Apple M2 Pro with 16 GiB RAM and Electron 42.11.1. Each fixture now includes 960 encrypted 256 × 144 JPEGs, enough for 20 complete pages. Images and metadata are synthetic. No personal hub, installed app or production source is changed.

The native benchmark now releases its temporary unlock result after extracting the generation, matching the real opening coordinator. Its previous retention of the complete catalogue would have distorted gallery memory measurements. It performs no forced garbage collection or heap dump. The real encryption, bounded reads, access checks, nonpersistent sessions, image cancellation and close/drain paths still run.

### Measurement method

The opt-in memory probe samples Electron process working sets every 100 ms and records main-process heap/external allocation counters. A separate 20 ms heartbeat observes main-loop delay. Checkpoints cover the idle baseline, unlock, initial gallery, paging, two idle seconds, close completion and two further idle seconds. Gallery phase maxima include the first page change; the initial gallery checkpoint precedes that change. Process identity uses PID plus creation time internally; results contain only numeric categories and anonymous indices.

The summed working sets are **sampled aggregate Electron RSS**, not unique physical memory. Shared pages can be counted more than once. Main-thread sampling misses intervals when synchronous work blocks it, so per-process lifetime high-water marks are retained separately. Do not add those individual peaks to form a simultaneous application peak. The values follow the installed runtime and [Electron memory metric definitions](https://www.electronjs.org/docs/latest/api/structures/memory-info). Main-process private memory checkpoints use [Electron's process memory API](https://www.electronjs.org/docs/latest/api/process#getprocessmemoryinfo), which is more useful than RSS alone for macOS compression.

Absolute numbers include the benchmark and its TypeScript loader. They are not packaged-app memory requirements. Electron metrics cover its main, renderer, GPU and utility processes; they do not establish whole-system consumption or include separately spawned native lock-helper memory. Fixture seeding and media generation run in an earlier process. Embedded Node reported zero for `arrayBuffers` despite nonzero external allocations; zero is not evidence of absent buffers. `arrayBuffers` is normally part of `external`, not an additional amount ([Node memory accounting](https://nodejs.org/api/process.html#processmemoryusage)).

Rapid paging starts on page two and makes real button-click attempts every 20 ms, moving between pages 1 and 20 until 60 transitions finish. Disabled buttons remain disabled; attempts and accepted actions are counted separately. Each published page must contain exactly 48 correctly ordered synthetic identities. The probe checks retirement of old image sources, final visible-image decoding, two animation frames and a further 200 ms of stable content. Renderer frame/timer gaps are measured only during the burst. This checks bounded button-driven paging, not full-catalogue continuous scrolling or a trace of GPU presentation.

A final extra page is requested immediately before normal close. Closed windows, drained measured list/preview-construction handlers, zero private disk cache and a fresh session on reopening are required. This does not prove that every close interrupted an in-flight request: the request can complete before close begins. Preview construction counts measure response preparation, not full response-body lifetimes or exact cancellation counts. Their maximum concurrency covers the session.

Reproduce from `.`, with a disposable workspace temporary directory:

```sh
THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_SIZES=10000,100000 THEATRUM_STARTUP_REPETITIONS=3 TMPDIR="$PWD/tmp/private-memory-paging-stage/temp" npm run benchmark:private-startup:native
```

Set `THEATRUM_STARTUP_PAGING_SORT=name` for the separate name-sort diagnostic, `THEATRUM_STARTUP_REOPENS=4` for five open/page/lock cycles, or omit `THEATRUM_STARTUP_MEMORY` for the memory-sampler control. The default is one reopening. These modes cannot be combined with the earlier cold-cache or helper-attribution modes. Run one native benchmark at a time, without competing builds or heavy tests.

### Memory results

The primary run used three fresh processes at each size, with one reopening per process: 12 measured sessions. The existing eight production source hashes matched the cold-cache stage throughout. The following ranges are across the three processes, including unlock, gallery, paging and reopening.

| Catalogue entries | Idle benchmark aggregate RSS | Sampled aggregate Electron RSS maximum | Main-process lifetime RSS peak | Renderer lifetime RSS peak |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 354–355 MiB | 668–673 MiB | 455–456 MiB | 183–188 MiB |
| 100,000 | 354–412 MiB | 1,079–1,128 MiB | 933–981 MiB | 187–189 MiB |

At 100,000 entries, sampled main heap maxima were 211–212 MiB and external allocations reached about 402 MiB. The aggregate maximum occurred during initial gallery preparation, including its fresh catalogue read. Individual heap, external and process peaks do not necessarily coincide. Sampling cost was at most 1.31 ms across the primary trials, but the largest sampling gap was 334 ms during synchronous startup work. These are bounded observations, not a complete instantaneous peak measurement.

After the first lock and two idle seconds, the 100,000-entry aggregate was 630–678 MiB; after the second it was 877–926 MiB. Main-process private memory rose from about 334–336 to 580–582 MiB, with external allocations increasing from about 7–10 to 206 MiB. This is a real memory-pressure observation in the harness, not merely a shared-page accounting artifact. It does not identify a retained owner or prove a leak: external counters may include freed but not yet collected, already-wiped buffers, and allocators can retain capacity.

A separate five-cycle diagnostic therefore repeated the same 100,000-entry paging workload in one process. Each checkpoint follows lock completion and two idle seconds:

| Cycle | Aggregate Electron RSS after lock | Main private memory | Main external allocations |
| ---: | ---: | ---: | ---: |
| 1 | 632 MiB | 330 MiB | 7.6 MiB |
| 2 | 807 MiB | 580 MiB | 206.7 MiB |
| 3 | 718 MiB | 486 MiB | 140.3 MiB |
| 4 | 723 MiB | 488 MiB | 140.4 MiB |
| 5 | 722 MiB | 489 MiB | 140.3 MiB |

Memory stabilized over cycles 3–5 of this one roughly 36-second diagnostic. Main lifetime RSS stopped increasing after cycle 3. Five distinct renderer identities were recorded, with no renderer process in any locked checkpoint. This does not prove absence of slower leaks or erasure from process/OS memory. The next useful memory investigation is the same fixture through compiled or packaged code, then longer/adversarial workloads, before attributing the benchmark's absolute footprint to the shipped application or changing buffer ownership.

The first attempt at the five-cycle diagnostic failed during reopening without identifying the exact cycle or cause. It produced no completed performance report and is excluded. Failure-only numeric state diagnostics and per-cycle numeric checkpoint output were added before the successful retry; no production code changed. The earlier failure remains **unexplained**, and the successful retry does not establish that it cannot recur.

### Rapid-paging results

Each primary session completed 60 accepted page transitions, for 720 transitions across 12 sessions. All click attempts were accepted in catalogue order. Card-ready timing measures the correctly ordered 48-card DOM, not decoded thumbnails. The final-image interval begins after the burst, so it is additional settling time rather than full latency from the final click.

| Entries | First-session card-ready p95 | Reopened card-ready p95 | Maximum card-ready time | Final visible images and paint opportunity after burst |
| ---: | ---: | ---: | ---: | ---: |
| 10,000 | 2.7–2.8 ms | 2.6–2.9 ms | 4.2 ms | 33–38 ms |
| 100,000 | 4.6–4.7 ms | 4.9–5.1 ms | 6.1 ms | 32–39 ms |

At 100,000 entries, main list-handler p95 was 2.8–3.1 ms. Paging performed no fresh catalogue reads. Main-loop delay during the paging phase stayed below 2.3 ms, and renderer animation-frame gaps stayed below 9.5 ms on this display. These timer/frame observations are specific to the test host and do not prove visual smoothness on other hardware. Close after an extra page request took 9–24 ms across both sizes, with the window destroyed and measured handlers drained.

A separate 100,000-entry name-sort run exercised the more expensive `Intl.Collator` path. Card-ready p95 was 32.9 ms on first opening and 25.9 ms on reopening, with maxima of 33.7 and 26.8 ms. Each session accepted 60 of 119 click attempts; the other 59 occurred while controls were intentionally disabled. Main list-handler p95 was 30.9 and 23.9 ms. No stale publication or frame gap over 50 ms was observed. The synthetic titles were already ordered; this does not cover worst-case sorting of arbitrary user titles. The result identifies sorting as a higher paging cost, but does not establish a correctness defect or require an immediate production change.

A control with memory sampling disabled retained the same workload and idle intervals. At 100,000 entries its card-ready p95 was 4.6 ms initially and 4.8 ms after reopening, overlapping the primary observations. This one control shows no large sampler effect on catalogue-order paging; it is not a precise overhead estimate. It retains the renderer paging probe and main request timing wrappers.

Across the smoke, primary, name-sort, successful five-cycle and sampler-control runs, **23 sessions completed 1,380 accepted page transitions**. Every published page had the expected ordering and 48-card bound; old image sources were removed and final visible images decoded correctly. No stale page replaced the final selection. List handlers remained serialized. Preview-response construction overlap reached more than three across superseded pages; this measures setup promises, not simultaneous delivery or a violation of the media admission limit.

All completed sessions passed fresh nonpersistent-session, zero private disk-cache, zero ordinary-session media-request, window destruction and measured-handler drain checks. Canary/password scans covered 990 smoke, 2,072 primary, 990 name-sort, 991 five-cycle and 991 control fixture/profile files. Only configured UTF-8/UTF-16LE markers are covered; OS diagnostics, swap and arbitrary encodings are outside those scans. The failed diagnostic is not counted as a passed privacy scan.

Benchmark module/injected-script syntax, numeric diagnostic checks, whitespace and independent method/evidence review passed. The production regression suite was not rerun because this stage changes only benchmark tooling and documentation. No application build, installation, commit, push or promotion was performed. Encryption parameters, caching isolation, access controls and cancellation remain unchanged.

Evidence under `tmp/private-memory-paging-stage` includes `results.json`, `primary-summary.json`, `baseline-source-check.json`, `native-smoke.log`, `native-primary.log`, `native-name-sort.log`, `native-reopen-cycles-reviewed.log` and `native-no-memory-sampler.log`. The failed attempt is retained in `native-reopen-cycles.log`. Aggregate evidence records fixture locations, source hashes, completed checks and limitations. Successful measured fixtures were `private-startup-native-gNE9mg`, `private-startup-native-f7Y0Vg`, `private-startup-native-5WW85K`, `private-startup-native-WnLH1L` and `private-startup-native-XlWLGO` beneath repository `tmp/`.

No production correction is justified by this stage alone. Remaining work includes compiled/packaged memory attribution, longer sessions, near-limit/adversarial metadata, diverse thumbnail dimensions/content, heavier unordered sorting, clip seeking, lock during deterministically suspended work, and Linux.


## Compiled-code memory comparison — 14 October 2026

The previous measurements included a TypeScript compiler and loader in the measured Electron process. This follow-up compares that existing benchmark with the production modules compiled ahead of time. It changes benchmark tooling and documentation only. The application already uses compiled code when packaged; these results do not represent a new application optimization.

### Compilation and controls

Preflight: repository `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, expected origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty worktree with prior changes preserved, and `vha.releaseWorktree=false`.

`bin/private-startup-compiled.mjs` uses installed TypeScript 5.9.3 and the production `tsconfig-serve.json`. Its only option overrides place output in a fresh fixture directory, set the repository as the source root, and prohibit emission on errors. It compiles the production entry points and their dependencies, then copies the fixed private UI assets and native privacy helpers with identical bytes. Production path resolvers, isolation, encryption, access checks and cancellation remain unchanged. The benchmark driver still starts the isolated gallery directly, so this is **compiled application code inside a benchmark**, not a complete packaged-app measurement.

The primary command, including its compilation step, was:

```sh
THEATRUM_STARTUP_CODE=paired THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_SIZES=10000,100000 THEATRUM_STARTUP_REPETITIONS=3 TMPDIR="$PWD/tmp/private-compiled-memory-stage/temp" npm run benchmark:private-startup:native > tmp/private-compiled-memory-stage/native-primary.log 2>&1
```

Its compiled artifact is `./tmp/private-startup-native-fWoYL7/compiled`. No application package was produced or replaced. The compiler runs in the parent launcher, outside Electron's measured memory. A manifest verifies 524 source/type inputs, 220 emitted JavaScript/source-map files and 16 fixed assets, plus the compiler and configuration, before and after measurement. The compiled Electron processes loaded 59 emitted modules and no `.ts` files, TypeScript compiler or `ts-node` modules. Both modes used Electron 42.11.1, embedded Node 24.19.0, Chromium 148.0.7778.280 and V8 14.8.178.38.

Each size has one encrypted fixture and three pairs of fresh processes, ordered source/compiled, compiled/source, source/compiled. Every process uses fresh profiles and performs an initial open and one reopening, each with 60 page transitions. Fingerprinting the encrypted fixture before and after each process confirms unchanged contents and warms its file data. This is not a cold-cache comparison. All earlier sampling, shared-page accounting, native-helper coverage and synthetic-media limitations still apply. Production compilation also preserves comments whereas the existing TypeScript benchmark removes them; this comparison is not an isolated allocation audit of the loader alone.

### Results

Ranges below cover three processes per mode and size, including both openings. MiB use powers of 1024.

| Entries | Mode | Idle aggregate RSS | Sampled aggregate RSS peak | Main-process lifetime RSS peak |
| ---: | --- | ---: | ---: | ---: |
| 10,000 | TypeScript benchmark | 355–359 MiB | 671–704 MiB | 456–485 MiB |
| 10,000 | Compiled code | 225–226 MiB | 582–586 MiB | 348–349 MiB |
| 100,000 | TypeScript benchmark | 355–360 MiB | 1,080–1,086 MiB | 883–936 MiB |
| 100,000 | Compiled code | 225 MiB | 909–945 MiB | 765–768 MiB |

The paired 100,000-entry trials show 130–135 MiB lower idle aggregate memory and 140–171 MiB lower sampled peaks with compiled code. Different collection/allocation timing means peak subtraction is not an exact measure of compiler ownership. Compiled peaks still rose 684–720 MiB above idle: the large catalogue's memory cost remains material. Main heap maxima were 150–155 MiB and external maxima about 268 MiB in compiled trials, versus 211 MiB and 402 MiB with the loader. These individual maxima need not coincide. The longest primary sampling gap was 375 ms; lifetime process peaks supplement the sampled figures without establishing a simultaneous whole-app peak.

At 100,000 entries, compiled card-ready p95 was 4.5–5.3 ms per session, with a 5.7 ms maximum. Source-mode values were 4.7–5.0 ms and a 6.2 ms maximum. Main list-handler p95 was 2.7–3.4 ms in compiled mode, with no catalogue rereads during the bursts. Final visible-image decoding and two animation frames took another 25–38 ms after each compiled burst. Initial unlock through visible images took 1.58–1.61 seconds compiled versus 1.55–1.62 seconds source: overlapping observations, not evidence of a startup speedup. At 10,000 entries compiled card-ready p95 was 2.5–3.0 ms; one 9.6 ms maximum was observed. No primary renderer frame gap exceeded 50 ms. All 1,440 primary transitions published the expected 48 cards and retired previous image sources.

### Repeated compiled openings

The separate compiled-only command was:

```sh
THEATRUM_STARTUP_CODE=compiled THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_REOPENS=4 THEATRUM_STARTUP_SIZES=100000 THEATRUM_STARTUP_REPETITIONS=1 TMPDIR="$PWD/tmp/private-compiled-memory-stage/temp" npm run benchmark:private-startup:native > tmp/private-compiled-memory-stage/native-five-cycles.log 2>&1
```

Its artifact is `./tmp/private-startup-native-rpC6f6/compiled`. Five sessions completed in about 36 seconds. Each checkpoint follows lock completion and two idle seconds:

| Cycle | Locked aggregate RSS | Main private memory | Main external allocations | Main lifetime RSS peak |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 678 MiB | 407 MiB | 136 MiB | 697 MiB |
| 2 | 710 MiB | 438 MiB | 138 MiB | 768 MiB |
| 3 | 708 MiB | 435 MiB | 137 MiB | 800 MiB |
| 4 | 713 MiB | 439 MiB | 137 MiB | 834 MiB |
| 5 | 716 MiB | 441 MiB | 137 MiB | 834 MiB |

Locked memory stayed within 708–716 MiB over cycles 2–5, but the lifetime high-water mark continued rising through cycle 4. This short run does not prove a stable long-term plateau or absence of a leak. All five renderer processes were retired; none remained in locked checkpoints. External counters cannot identify live plaintext or prove erasure. Two image error events occurred during the five-cycle paging bursts, one in cycle 1 and one in cycle 5. Final visible images decoded correctly and all pages stabilized. The events were not traced to their cause; cancellation is a possibility, not a confirmed explanation. Primary paired trials recorded no image errors. The earlier reopening failure and cold-cache attribution timeout did not recur here, but their causes remain unresolved.

### Validation and remaining work

The paired smoke, primary comparison and five-cycle run completed **33 sessions and 1,980 page transitions**. All passed fresh nonpersistent sessions, zero private disk-cache/default-session media requests, ordered bounded cards, final image decoding, window destruction and measured-handler drain checks. Scans covered 1,011, 2,206 and 987 profile/encrypted-fixture files respectively, without finding the configured password or canary in UTF-8/UTF-16LE. These scans do not cover OS diagnostics, swap or arbitrary encodings. Compiler/input/output/asset identities passed for all three runs, and the eight production source hashes still match the earlier cold-cache and memory stages.

Production TypeScript compilation, benchmark syntax, whitespace checks and independent method/evidence review passed. Four negative method checks rejected a wrong module root, manifest hash, output count and reuse of an existing compilation directory; the original payload still verified afterward. The full production regression suite was not rerun because no production code changed in this stage. No commit, push, installation, release or promotion was performed.

Evidence is in `tmp/private-compiled-memory-stage`: `results.json`, `primary-summary.json`, `five-cycle-summary.json`, `smoke-summary.json`, `native-primary.log`, `native-five-cycles.log` and `native-smoke.log`. Raw reports/manifests are in `tmp/private-startup-native-fWoYL7`, `tmp/private-startup-native-rpC6f6` and `tmp/private-startup-native-IQkBUf` respectively.

No production correction follows from these measurements alone. Next investigate longer compiled sessions, catalogue allocation lifetimes and the transient image errors, then near-limit/adversarial metadata, larger or varied previews, heavier unordered sorting, clip seeking and deterministic cancellation during locking. Full packaged-app and Linux measurements remain outstanding.


## Longer compiled sessions and transient image errors — 15–16 October 2026

Preflight again confirmed `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git` and `vha.releaseWorktree=false`. The worktree remains dirty; earlier changes were preserved. This stage changes benchmark instrumentation and documentation only. All eight measured production source hashes still match the previous stage. No application was packaged or installed.

The benchmark now releases its own strong references to closed windows and sessions before locked memory observations, keeps only numeric cycle results, and uses a `WeakSet` to check fresh session identities. Production session denial handlers remain untouched. It supports 25 compiled open/page/lock cycles and extra final-idle samples without forced garbage collection. Optional diagnostic observers preserve original promises, response bodies, buffers and exceptions. Their observations are bounded numbers/booleans, with no URLs, catalogue text or media retained in reports.

### Foreground run and memory after locking

Two fresh compiled Electron processes each opened the 100,000-entry fixture 25 times, made 60 accepted page transitions per opening, and locked/destroyed the gallery. Every cycle includes two seconds settled before lock and two seconds idle afterward; each process then waited another 20 seconds. The exact command was:

```sh
THEATRUM_STARTUP_CODE=compiled THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_KEEP_VISIBLE=1 THEATRUM_STARTUP_REOPENS=24 THEATRUM_STARTUP_FINAL_IDLE_SECONDS=20 THEATRUM_STARTUP_SIZES=100000 THEATRUM_STARTUP_REPETITIONS=2 TMPDIR="$PWD/tmp/private-long-session-stage/temp" npm run benchmark:private-startup:native > tmp/private-long-session-stage/native-primary-visible.log 2>&1
```

The compiled artifact is `./tmp/private-startup-native-BYqTxR/compiled`; its sibling `results.json` contains the raw results. Each measured process ran for about 198.5 seconds and loaded no TypeScript/compiler modules. The fixture window stayed above other windows; this is benchmark-only Z-order control. Foreground timing fails if it observes any hidden interval. Production background behavior is unchanged.

| Observation | Process 1 | Process 2 |
| --- | ---: | ---: |
| Sampled aggregate RSS peak | 928.8 MiB | 953.7 MiB |
| Main-process lifetime RSS peak | 849.7 MiB | 862.6 MiB |
| Aggregate RSS at final two-second locked checkpoint | 709.3 MiB | 743.4 MiB |
| Aggregate RSS after another 20 seconds | 343.2 MiB | 374.0 MiB |
| Final aggregate above startup baseline | 118.3 MiB | 149.0 MiB |
| Locked aggregate median change: cycles 21–25 minus 6–10 | +20.8 MiB | +19.0 MiB |
| Locked main-private median change over those windows | +7.2 MiB | +3.8 MiB |

The large idle decrease occurred entirely in main-process RSS between the extra +5 and +10 second samples, approximately **7–12 seconds after close**. Renderer memory was already zero at every locked checkpoint; GPU/utility memory was unchanged during the decrease. Main heap fell from about 123–124 MiB to 8.2 MiB, external allocations from 137 MiB to 4.14 MiB, and main private memory from 450–453 MiB to about 75 MiB. Main private memory still ended roughly 44 MiB above startup baseline.

These runs did not accumulate a full catalogue's memory each cycle. Most main-process memory remaining at the two-second checkpoints was reclaimed during the longer idle. This is consistent with delayed reclamation; allocation ownership and the exact reclamation mechanism were not traced. The allocation ownership of the remaining footprint and longer-duration growth are unquantified, so this is not proof of no smaller leak or complete baseline recovery.

All **3,000 transitions** published the expected 48 cards with no retained old image source, wrong publication or extra catalogue read. Per-cycle card-ready p95 was **4.6–5.4 ms**, with worst individual publications of 15.2/6.7 ms. Main list-handler p95 was 2.7–3.5 ms. Final visible-image decoding and two animation frames took another 31–50 ms after each burst; card readiness alone does not measure image readiness. Each process recorded one transient burst image error, at cycle 8/14 respectively, while final visible images decoded successfully. The original failed elements were not individually traced in these primary runs.

### Visibility interruption retained as incomplete evidence

The earlier long attempt, `./tmp/private-startup-native-e54s3Q`, completed 17 cycles but timed out on final images in cycle 18 while `document.hidden` was true. Its window was visible but unfocused. It has no complete final verification and is excluded from successful-run totals. Its historical image error remains inconclusive; the earlier probe did not record source attributes.

A separate controlled hide/show diagnostic in `tmp/private-startup-native-nsg2ZD` reproduced a scheduling mechanism twice: a hidden page had 48 cards, zero image sources, 48 pending observer jobs and no animation-frame callback or preview response constructions. Showing the same page loaded 20 visible images in **65–73 ms**, without reload or policy changes. This supports visibility as a possible explanation for the interrupted timing, but cannot prove the cause of its individual image error. If hiding occurs during the final animation-frame wait, failure can still wait until foreground restoration or the outer timeout; it cannot produce a successful foreground result.

### Separate image-error diagnostic

The 25-cycle diagnostic ran separately from the primary memory/timing results:

```sh
THEATRUM_STARTUP_CODE=compiled THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_IMAGE_DIAGNOSTIC=1 THEATRUM_STARTUP_KEEP_VISIBLE=1 THEATRUM_STARTUP_REOPENS=24 THEATRUM_STARTUP_FINAL_IDLE_SECONDS=20 THEATRUM_STARTUP_SIZES=100000 THEATRUM_STARTUP_REPETITIONS=1 TMPDIR="$PWD/tmp/private-long-session-stage/temp" npm run benchmark:private-startup:native > tmp/private-long-session-stage/native-image-diagnostic-20261016.log 2>&1
```

Its compiled artifact and raw report are under `./tmp/private-startup-native-xeTgSQ`. Of **12,390 preview attempts**, 12,365 constructed successful responses and **25 were rejected by the real reservation limit**. Admission reached four 32 MiB image reservations, or 128 MiB. All admitted whole-preview reads succeeded; all 12,440 observed decryptions succeeded (including catalogue/activation operations). There were no unclassified construction rejections. All observed reservations had released before the pre-lock snapshots; the longest observed lifetime was 31.4 ms.

Cycles 8/16 had four/21 admission rejections and four/21 renderer errors. Each failed image element was subsequently removed during navigation; none was counted as successfully reloaded, and none remained unresolved at the snapshot. Final-page decoding and privacy checks passed in all 25 cycles. This confirms admission pressure during rapid paging and supports it as an explanation for the error pattern. Aggregate counters do not pair individual renderer errors with requests, establish the cause of previous runs' errors, or prove that successful response construction means successful delivery/decode.

The renderer retires old jobs immediately while their native work can still be draining. The existing 128 MiB admission bound prevents excess concurrent image reservations, and image failures use finite retries. No production correction or increased limit follows from transient errors alone. Diagnostic observers add work, so their error frequency and timings must not be compared directly with the primary run as a regression.

### Same-page retry under controlled admission pressure

A separate 1,000-entry fixture reserves the four existing 32 MiB slots through the real session admission path, navigates with the real Next button, and waits for a renderer image error plus a reservation rejection. It verifies that no preview read began while the budget was full, releases the reservations, and leaves the page unchanged. Only the normal gallery retry timers can restart the images. Releases run in `finally` on failure as well as success.

```sh
THEATRUM_STARTUP_CODE=compiled THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_IMAGE_DIAGNOSTIC=1 THEATRUM_STARTUP_ADMISSION_DIAGNOSTIC=1 THEATRUM_STARTUP_KEEP_VISIBLE=1 THEATRUM_STARTUP_SIZES=1000 THEATRUM_STARTUP_REPETITIONS=1 TMPDIR="$PWD/tmp/private-long-session-stage/temp" npm run benchmark:private-startup:native > tmp/private-long-session-stage/native-admission-diagnostic-20261016.log 2>&1
```

The artifact and report are under `./tmp/private-startup-native-mn7KkR`. Both initial and reopened sessions passed. Six/17 image elements failed while admission was saturated; **all six/17 recovered on the same elements**, with no retirement, unresolved error, reload or manual retry. The visible page decoded and reached a paint opportunity **340/356 ms after capacity was released**. Each session read 20 previews after release and zero while saturated. The maximum remained four reservations/128 MiB, and all reservations drained.

This directly verifies recovery from brief real admission pressure without increasing limits. It does not test sustained exhaustion or lock/navigation during a pending automatic retry. Existing unit tests cover finite thumbnail retry exhaustion, page retirement, ignored late callbacks and lock cleanup; deterministic native interruption during retry remains a separate coverage gap. No production change is warranted by the observed transient errors.

### Verification and limits

The smoke, controlled visibility, primary, natural image-diagnostic and focused retry runs completed **85 sessions and 5,100 burst transitions** across six measured processes. All passed fresh nonpersistent sessions, zero private disk-cache bytes/default-session requests, expected pages, final image decoding, destroyed windows and measured-handler drainage. Canary scans covered **4,960 files**. The 17 completed cycles from the interrupted run are excluded. Extra controlled visibility/retry navigation is not counted as burst transitions.

Each successful run verified its 524 source/type inputs, 220 outputs and 16 assets (778 identities), compiler/configuration identity and unchanged encrypted fixture contents. Method checks verified that image observers preserve original promise/response/buffer/error identities, do not read response bodies, account for repeated release only once and isolate late callbacks from later cycles. Benchmark and injected-renderer syntax, whitespace and independent method/evidence review passed. The full production regression suite was not repeated because production code did not change. The main diagnostic snapshot is taken before lock because direct lock release bypasses its observation wrapper; actual production cleanup checks provide the separate drain evidence.

The nominal 100 ms memory sampler had gaps up to 408/384 ms in the primary runs, and aggregate RSS double-counts shared pages. Lifetime peaks are separate process observations, not a simultaneous aggregate. Private-memory queries are asynchronous relative to RSS snapshots. No forced GC, heap dump or allocation trace was used. Fixture hashing warmed encrypted data pages; these are synthetic compiled-process observations, not cold-cache, long-duration packaged-app or platform-wide measurements. Canary scans do not cover OS diagnostics, swap or arbitrary encodings.

Evidence is retained under `tmp/private-long-session-stage`, including `results.json`, `primary-summary.json`, `image-diagnostic-summary.json`, `method-validation.json`, the command logs and the dated pause checkpoint. Raw smoke results are in `tmp/private-startup-native-RhXwgT`; the other fixture paths are listed above. No commit, push, promotion, application package or installed app changed in this stage.

Next measure remaining allocation ownership/full packaged-app memory, near-limit or adversarial metadata, larger and varied previews, heavier sorting, clip seeking and deterministic cancellation during lock. macOS/Linux recovery and platform artifact checks remain outstanding.


## Navigation and Lock during pending thumbnail retries — 16 October 2026

Preflight confirmed `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty worktree and `vha.releaseWorktree=false`. Earlier pending changes were preserved. This stage adds synthetic native diagnostics and documentation; production code and privacy limits are unchanged. No application was packaged or installed.

### Method

The new `THEATRUM_STARTUP_RETRY_INTERRUPTION=1` mode fills the real four-image/128 MiB reservation budget, uses the actual Next control to request another page, and observes real admission failures. A bounded observer around native `setTimeout`/`clearTimeout` tracks the unchanged 300/600 ms image retry timers. It preserves handles, delays, callback arguments and callback `this`. A launcher-side syntax-tree check verifies that those delays belong only to the gallery's image-retry path. The measured compiled Electron process still loads no TypeScript/compiler modules.

For each case, a microtask runs after `job.timer` assignment, records the exact timers still pending, and clicks the actual navigation or Lock button. The observer never invokes the pending retry callbacks, extends their delays or clears them itself. Numeric pre-action evidence reaches the main harness through a fixture-only console marker before the real control runs; native Lock is not delayed to collect renderer results. The diagnostic does not add a preload capability or replace the production Lock handler.

Navigation waits for the replacement page to decode, then observes for at least **1.2 seconds**, beyond both normal retry delays combined. It checks the captured timers, 48 retired image elements, replacement card identities and old-page preview requests. Temporary references to old images are released afterward. Lock instead awaits the real IPC, destroyed window, browser cleanup and session revocation drainage, then observes main-process work for at least 1.2 seconds. A stale-generation preview call must be rejected before any read or decryption. Manual reservations are released in `finally`; Lock's own release/drain happens before balancing the diagnostic wrappers.

### Commands and coverage

The smoke command was:

```sh
THEATRUM_STARTUP_CODE=compiled THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_IMAGE_DIAGNOSTIC=1 THEATRUM_STARTUP_RETRY_INTERRUPTION=1 THEATRUM_STARTUP_KEEP_VISIBLE=1 THEATRUM_STARTUP_SIZES=1000 THEATRUM_STARTUP_REPETITIONS=1 TMPDIR="$PWD/tmp/private-retry-interruption-stage/temp" npm run benchmark:private-startup:native > tmp/private-retry-interruption-stage/native-smoke.log 2>&1
```

Its compiled artifact and raw report are under `./tmp/private-startup-native-qOxn1m`. The primary command was:

```sh
THEATRUM_STARTUP_CODE=compiled THEATRUM_STARTUP_MEMORY=1 THEATRUM_STARTUP_PAGING=1 THEATRUM_STARTUP_IMAGE_DIAGNOSTIC=1 THEATRUM_STARTUP_RETRY_INTERRUPTION=1 THEATRUM_STARTUP_KEEP_VISIBLE=1 THEATRUM_STARTUP_SIZES=1000,100000 THEATRUM_STARTUP_REPETITIONS=2 TMPDIR="$PWD/tmp/private-retry-interruption-stage/temp" npm run benchmark:private-startup:native > tmp/private-retry-interruption-stage/native-primary.log 2>&1
```

Its compiled artifact and raw report are under `./tmp/private-startup-native-2vmMAj`. Repetition two reverses the retry-stage order, so each catalogue size covers both pending delays in both fresh and reopened sessions:

| Catalogue entries | Fresh, 300 ms pending | Fresh, 600 ms pending | Reopened, 300 ms pending | Reopened, 600 ms pending |
| ---: | --- | --- | --- | --- |
| 1,000 | Navigation and Lock passed | Navigation and Lock passed | Navigation and Lock passed | Navigation and Lock passed |
| 100,000 | Navigation and Lock passed | Navigation and Lock passed | Navigation and Lock passed | Navigation and Lock passed |

The smoke adds four cases. Together the runs completed **20 interruption cases in 10 sessions**, across five measured processes, plus **600 accepted paging transitions**. Additional diagnostic navigation is excluded from that transition total.

### Results

- Every navigation case cancelled all captured pending timers. **No captured callback fired afterward**. At the settled observation, no retired image retained a source, was visible or stayed connected, and the replacement page contained the expected 48 cards. This is a DOM checkpoint, not continuous observation of every rendered frame. Old-page request counts did not increase during retirement drainage or the subsequent quiet observation.
- Every Lock case reached the real handler exactly once, destroyed the window, revoked the generation/signal and completed browser/session cleanup. Tracked handlers and preview construction drained. **No preview call, whole-preview read or decryption occurred during the post-close observation**. Each explicit stale-generation preview attempt was denied before storage access.
- Both stages began with observed renderer errors, actual pending retry timers and admission rejections; no preview read occurred while the budget was full. Preparing a 600 ms retry necessarily executes earlier 300 ms retries. Those earlier callbacks are excluded from the pending-at-action cohort.
- All sessions remained nonpersistent with zero private disk-cache bytes and no default-session media requests. All final paging checks passed with no independent burst image errors. Locked checkpoints contained no renderer process.

After window destruction, renderer callback counts cannot be measured. The Lock result establishes destruction, revocation, cleanup and absence of subsequent main-process delivery; it does not claim an observed post-destruction callback count. Navigation provides the direct callback-cancellation observation. The new diagnostic-inclusive `close.ms` includes saturation/setup and the post-close wait, and is explicitly labelled in primary results; it must not be compared with ordinary disposal latency. The earlier smoke lacks that label, but has the same limitation. Default benchmark close timing is preserved.

### Verification and remaining scope

The two runs scanned **3,005** profile/encrypted-fixture files without finding the configured password or canary in the tested UTF-8/UTF-16LE encodings. Each compiled fixture verified 524 source/type inputs, 220 outputs and 16 assets (778 identities), compiler/configuration identity and unchanged encrypted contents. All eight production hashes match the previous stage. These checks do not cover OS diagnostics, swap, arbitrary encodings or a full packaged app.

Method checks verified native timer forwarding, both pending cohorts, control selection, assignment ordering, reference cleanup and bounded output. A negative control deliberately left a fake native timer uncancelled: its callback executed and the observer detected it, demonstrating that the probe does not make the assertion pass by cancelling work itself. Syntax, whitespace and independent review passed. The full production regression suite was not repeated because production code did not change.

No product fix was required by these results. The existing cancellation and locking behavior handled the tested pending retries without a weaker admission limit, cache policy, access check or lifetime boundary. Evidence is in `tmp/private-retry-interruption-stage/results.json`, `summary.json`, `method-validation.json` and the command logs. No commit, push, promotion or installed application changed.

This closes the pending thumbnail-retry navigation/Lock coverage gap for these synthetic macOS workloads. Full packaged-app memory/allocation ownership, larger and diverse media, adversarial catalogues, original-video/clip seeking and platform-specific recovery remain separate work.

## Packaged full-host memory — 16 October 2026

### Test package and method

This stage measures the packaged main application, ordinary Angular renderer and native private-hub workflow together. It uses synthetic data only. The repository is `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, expected fork origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty with the existing pending development changes preserved, and `vha.releaseWorktree=false`.

The exact local test build command was:

```sh
test ! -e release-test-private-packaged-memory && THEATRUM_PRIVATE_TEST_OUTPUT=release-test-private-packaged-memory TMPDIR="$PWD/tmp/private-packaged-memory-stage/temp" npm_config_cache="$PWD/tmp/npm-cache" ELECTRON_BUILDER_CACHE="$PWD/tmp/electron-builder-cache" CSC_IDENTITY_AUTO_DISCOVERY=false npm run electron:mac:private:test > tmp/private-packaged-memory-stage/build.log 2>&1
```

The artifact is `./release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app`. This is an unsigned Apple Silicon development test package, not a production release. Packaging, packaged startup, runtime/media/licensing verification and all 12 packaging tests passed. The ASAR SHA-256 is `30066f65451d3e28a279cc85a44b10d6d887919d45d70e1915f313d4aba9dad8`. No installed app was replaced.

`bin/benchmark-private-package-memory.mjs` copies the test bundle into a fresh workspace fixture and retains its exact archive as `payload.asar`, with byte-identical physical companion files, native helpers and executable. A small fixture launcher loads the untouched packaged `main.js`; no application module export or readiness gate is replaced. The original package and copied payload are fingerprinted before/after, including unpacked file inventories. The fixture does not change fuses and is not signing acceptance or a literal launch of the untouched original bundle.

A separate packaged process creates and locks the encrypted hub, then exits before the measured app starts. Each measured process opens a one-video public synthetic ordinary hub and waits 20 seconds after its thumbnail decodes for baseline observations. It then invokes the registered native **Open private hub** action, fills the actual password form, decodes private gallery thumbnails, performs 60 real paging transitions and clicks **Lock**. Native file-picker, singleton and recent-document adapters are restricted to fixture behavior; ordinary external network requests are blocked. Production private session, access, cancellation, cache and cleanup policies are unchanged.

The private catalogue has either 1,000 or 100,000 metadata entries, with 960 encrypted 256 × 144 JPEG previews covering the first 20 pages. The paging probe observes real controls/DOM without changing packaged assets, IPC, admission or retry behavior. Test windows are kept visible to avoid background scheduling interference. Repeated cycles create fresh nonpersistent password and gallery sessions. Fixture references to retired windows/sessions are released before idle observations; identity checks use a weak set or numeric process IDs. The ordinary renderer remains alive throughout, as it does in the application.

Memory is sampled every 100 ms. Checkpoints record aggregate process working sets, category working sets, main RSS/heap/external allocations and the main process's reported private memory. After ordinary restoration, checkpoints occur at approximately 0, 2, 5, 10, 20 and 30 seconds. No forced garbage collection, heap dumps or cache eviction is used. Seeding, integrity hashing and file scans finish outside the measured periods; the files are warm, not controlled cold-cache data.

Run these from the repository root above, sequentially:

```sh
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 1000 1
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 3
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 3
```

The three generated fixture roots are `tmp/private-package-memory-1YaoLR`, `tmp/private-package-memory-9zQUsR` and `tmp/private-package-memory-N6QA2i`. Each retains metadata, exact package/driver identities, per-cycle results and a final report. Exact redirected commands, build/test logs and the combined summary are under `tmp/private-packaged-memory-stage`.

### Results

All values below are MiB. Aggregate working sets include shared pages more than once and include the intentionally retained ordinary renderer, GPU and utility processes. They cover Electron-reported processes; the separately spawned native lock helper and unreported OS processes are excluded.

| Packaged process | Ordinary baseline aggregate | Sampled aggregate peak | Aggregate 30 seconds after successive Locks | Main private memory: baseline → successive 30-second readings |
| --- | ---: | ---: | --- | --- |
| 1,000 entries, one cycle | 531.8 | 673.6 | 468.3 | 65.9 → 65.3 |
| 100,000 entries, three cycles, first process | 532.8 | 1,104.6 | 558.5 / 552.9 / 555.5 | 65.3 → 71.3 / 66.5 / 69.0 |
| 100,000 entries, three cycles, fresh process | 533.1 | 1,106.3 | 559.0 / 553.2 / 485.0 | 64.7 → 71.1 / 65.7 / 68.7 |

At 100,000 entries, settled open-gallery totals were 1,024.5–1,100.4 MiB. Immediately after ordinary restoration they were 836.7–916.2 MiB. The remaining large decrease occurred by the five-second checkpoint on first opening, and between the ten- and twenty-second checkpoints on reopened cycles. The main JavaScript heap returned to 9.2–9.9 MiB, compared with 10.0–10.1 MiB before opening; external allocations returned to approximately 4.0 MiB from 134.5–136.5 MiB while open. Main RSS after 30 seconds was 211.2–230.8 MiB, compared with approximately 193 MiB initially. Reported main private memory is a different metric and stayed much closer to baseline, as shown above.

The main-process lifetime RSS peaks were 806.3 and 815.2 MiB in the large trials. These are not simultaneous aggregate peaks and must not be added to the sampled totals. Main-thread sampling gaps reached approximately 371 ms, so short synchronous peaks may be missed. The sampler reported no errors.

Real Lock-to-ordinary-restoration took **44.4–51.5 ms** for the large hubs. Every private window/webContents was destroyed, and no former private renderer process appeared at any post-lock checkpoint. All 14 password/gallery sessions were distinct, nonpersistent, sandboxed and isolated from the ordinary bridge, with zero measured disk-cache bytes before/after closure. The actual normal-operation boundary paused/restored correctly and the ordinary menu/body became usable again. Only the synthetic ordinary catalogue was offered to the fixture's recent-document adapter.

All **420 paging transitions across seven sessions** passed with correct bounded cards, no retained old image sources, no observed image errors and decoded final visible pages. At 100,000 entries, per-cycle card-publication p95 was 5.5–5.8 ms and the maximum was 6.0 ms. Native-open-to-first-ready-gallery took 1.72–1.75 seconds; this includes ordinary save/pause, synthetic picker/password entry and prompt teardown, so it is not a decryption-only time.

Persistent scans covered **5,927 file checks** across seed profiles, ordinary profiles/hubs and encrypted storage. No configured password/private marker appeared in tested UTF-8/UTF-16LE forms. Encrypted records and package materials remained byte-identical. Syntax, whitespace, packaging tests and independent method/result review passed; the eight measured production source hashes remained unchanged. The full production regression suite was not repeated because this stage adds test instrumentation and documentation only.

### Interpretation and remaining limits

These runs demonstrate prompt private-renderer destruction and delayed natural reclamation in the packaged full host. They do **not** show a catalogue-sized allocation accumulating across the tested reopen cycles. Main private memory and heap return close to their own baselines. The changing ordinary renderer/GPU working sets also contribute to aggregate decreases, including totals below the initial baseline; a whole-app RSS difference cannot be assigned solely to private data.

No production correction is justified by these measurements. A small residual allocation, native cache or allocator ownership is not established by these counters; three cycles per fresh process cannot rule out smaller or longer-term leaks. The prior 25-cycle compiled standalone results are a different workload and should not be directly subtracted from these full-host totals.

Lock revokes access and destroys the private renderer; these observations do not prove immediate erasure of all decrypted strings, allocator pages, OS caches or swap. Scans do not cover arbitrary encodings or OS diagnostics. Varied large images/filmstrips/clips, original-video seeking, adversarial catalogues, longer packaged sessions and Linux behavior remain separate coverage. Existing privacy protections were preserved. No installation, commit, push, promotion or publication occurred.

## Longer packaged sessions and retained memory — 18 October 2026

### Scope and method

Preflight confirmed `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty with earlier pending changes preserved, and `vha.releaseWorktree=false`. This stage reuses the unsigned local test package at `./release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app`. Its original build command and provenance are recorded in the preceding section; no new app was built or installed.

All 26 recorded package materials, including the 20-file unpacked inventory, matched the previous test package. The archive remains SHA-256 `30066f65451d3e28a279cc85a44b10d6d887919d45d70e1915f313d4aba9dad8`. All eight measured production source hashes also matched. The only code change in this stage raises the test launcher's cycle limit from five to ten, matching the existing native driver's bound. Production code, privacy policy and the measured native/probe drivers are unchanged.

Two fresh packaged processes each performed ten real open/password/gallery/page/Lock sequences for a synthetic 100,000-entry catalogue, with 960 previews. The existing method retains a 20-second ordinary baseline, 60 rapid paging transitions per cycle, and 0/2/5/10/20/30-second locked checkpoints. Separate seed processes, isolated workspace profiles, exact copied production payloads, ordinary workspace restoration, nonpersistent private sessions, cache checks and persistent canary scans remain in place. No forced collection, heap dump, session reuse or handler replacement was used. The measured periods lasted 374.4 and 374.0 seconds.

Exact commands, run sequentially from the repository root:

```sh
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 10 > tmp/private-packaged-long-session-stage/first.log 2>&1
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 10 > tmp/private-packaged-long-session-stage/second.log 2>&1
```

Fixtures are `tmp/private-package-memory-sFRcmH` and `tmp/private-package-memory-bIELCg`. Preflight/package identities, command logs, raw-result references, summary calculation and combined summary are retained under `tmp/private-packaged-long-session-stage`.

### Smaller post-lock growth reproduced

The longer sequences reveal a smaller retained-memory trend that the preceding three-cycle measurements could not establish. Main-process reported private memory, in MiB, measured 30 seconds after each Lock:

| Completed cycle | First process | Second fresh process |
| ---: | ---: | ---: |
| 1 | 71.3 | 73.3 |
| 2 | 66.4 | 66.2 |
| 3 | 68.8 | 68.0 |
| 4 | 70.8 | 70.5 |
| 5 | 72.9 | 72.7 |
| 6 | 75.0 | 74.6 |
| 7 | 77.8 | 77.0 |
| 8 | 80.0 | 79.6 |
| 9 | 81.6 | 81.9 |
| 10 | 84.5 | 82.7 |

Ordinary baseline main private memory was **64.6/65.5 MiB**. Excluding the first cycle's warmup variation, cycle two to cycle ten rose **18.03/16.50 MiB**. Median pairwise slopes across reopened cycles 2–10 were **2.236/2.189 MiB per cycle**. Comparing the median of cycles 2–4 with cycles 8–10 gives increases of **12.86/13.86 MiB**. These are descriptive statistics for this workload, not a leak threshold, fitted lifetime forecast or ownership proof. Calculations use unrounded raw readings.

Main heap growth was much smaller: the early/late reopened medians rose **0.569/0.334 MiB**, and all 30-second heap readings remained about 9.1–10.4 MiB. Main external allocations stayed approximately **4.03 MiB** after Lock. Main RSS early/late medians rose **8.77/11.16 MiB**. This distinguishes the larger private-memory counter increase from a whole decrypted catalogue accumulating on the JavaScript heap, but does not identify which allocations remain live or reserved.

Whole Electron working-set totals still finished below their initial ordinary baselines: **496.2/498.9 MiB** after the final Lock, versus **532.5/529.2 MiB** before the first private opening. Ordinary renderer and graphics-process changes can mask main-process growth. Sampled aggregate peaks were **1,043.2/1,043.7 MiB**, and main lifetime RSS peaks were **801.4/807.6 MiB**. The aggregate double-counts shared pages, excludes the separately spawned native lock helper and unreported OS processes, and is not a complete physical-memory footprint. Sampling gaps reached 377 ms; no sampler error occurred.

The first run's ten retained numeric per-cycle reports serialize to 62,757 bytes. Their actual V8/allocator footprint was not measured. The fixture retains numeric histories and its synthetic password for repeated unlocks; this is bounded instrumentation overhead and precludes any claim of secret erasure. The serialized payload is not itself a measurement or rigorous bound on instrumentation memory. Controls are still needed before attributing the observed private-memory growth.

### Functional and privacy checks

Both runs completed all **20 cycles and 1,200 paging transitions** with correct bounded card publication, removal of retired image sources and decoded final visible pages. Per-cycle card-publication p95 was **5.6–6.1 ms**, with a maximum of **8.4 ms**. Lock-to-ordinary-restoration was **26.8–51.3 ms**. All 40 private password/gallery sessions were distinct, sandboxed and nonpersistent, with zero measured disk-cache bytes. No former private renderer appeared at any of the 120 post-lock checkpoints; ordinary admission, menu and body restoration passed.

There were **13 observed image-error events during rapid paging**: one in the first run and twelve in the second. All settled final pages decoded. This run does not pair error events with request/admission/cancellation outcomes, so it cannot establish their cause or claim that the same failed elements recovered. The earlier controlled retry work establishes recovery/cancellation behavior for its separate workload, not attribution of these new events.

Encrypted contents and original/copied package identities remained unchanged. **3,953 persistent file checks** found no configured password/private marker in the tested UTF-8/UTF-16LE forms. Source identity checks, syntax, whitespace and independent method/numerical review passed. The full production regression suite and packaging tests were not repeated because no production or packaging behavior changed.

### Interpretation and next investigation

The result is a **reproducible smaller post-lock retention signal**, with allocation ownership unresolved. It is not evidence of catalogue-sized accumulation, remaining private renderers, lost access isolation or proven physical-memory erasure. Ten cycles per process cannot establish a long-term plateau or distinguish a leak from retained native session state, caches, allocator behavior and test overhead.

Read-only source inspection found a candidate owner chain: retired sessions intentionally keep denying request and permission/protocol handlers, several of which capture the closed private browser and its hub/coordinator references. Gallery row/maps are explicitly cleared, hub locking detaches its store and clears hashes, and successful admission slots are released. Whether Electron retains those sessions or this chain accounts for the measured growth has not been established. Removing deny-access handlers or reusing private partitions would weaken the boundary and was not attempted.

The next targeted diagnostic should count retired-session reachability and lifecycle listeners without strong references or forced collection, and compare actual password-prompt cancellation with full gallery opening at matched numbers of fresh sessions. This can help separate session setup from catalogue work before considering a correction. Transient paging errors also need request-level attribution if they affect settled UI behavior. No lifecycle fix is claimed from this measurement stage. No commit, push, promotion, publication or installed-app change occurred.

## Session and listener retention after Lock — 18 October 2026

### Scope and diagnostic method

Preflight again confirmed `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty with earlier pending work preserved, and `vha.releaseWorktree=false`. The existing unsigned test app at `release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app` was reused. All 26 recorded package materials and eight production source hashes matched the preceding stage; archive SHA-256 remains `30066f65451d3e28a279cc85a44b10d6d887919d45d70e1915f313d4aba9dad8`. No production implementation, privacy policy or package payload changed.

The benchmark now accepts an optional `full` or `cancel` argument. It records at most 20 weak observations of already-observed private Session, BrowserWindow, WebContents and native Menu wrappers. Only numeric counts are retained in results. WeakRefs are dereferenced once per cycle, after the final 30-second memory reading; there are no retired-partition lookups, strong wrapper arrays, forced collection, heap dumps or handler replacements. Listener observations count EventEmitter listeners on app, powerMonitor, ipcMain and the ordinary window/contents, with selected lifecycle channels counted separately. They do not enumerate `ipcMain.handle` registrations or compare callback identities.

The full run uses ten real password/gallery/page/Lock cycles for a synthetic 100,000-entry hub and 960 previews. The control uses ten pairs of actual empty-password **Cancel** clicks: twenty fresh password sessions, matching the full run's ten password plus ten gallery sessions. The coordinator returns from cancellation before `createSession()` or hub unlocking. Both retain the 20-second ordinary baseline and 0/2/5/10/20/30-second post-close checkpoints. Package copying, separate seeding, synthetic workspace profiles, warmed files, cache checks and final persistent scans follow the preceding method. Aggregate/RSS counters and secret-erasure limitations still apply.

Exact completed-run commands from the repository root:

```sh
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 10 full > tmp/private-session-retention-stage/full.log 2>&1
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 10 cancel > tmp/private-session-retention-stage/cancel-retry.log 2>&1
```

Completed fixtures are `tmp/private-package-memory-z0BsW1` and `tmp/private-package-memory-SvrlbP`; measured periods lasted **374.0/326.0 seconds**. Logs, identities, raw-result references, calculation script, summary and incomplete-run evidence are under `tmp/private-session-retention-stage`.

### Results

Main-process reported private memory, in MiB, 30 seconds after each Lock or cancellation pair:

| Completed cycle / pair | Full hub | Two cancelled prompts |
| ---: | ---: | ---: |
| 1 | 73.7 | 64.4 |
| 2 | 66.9 | 61.8 |
| 3 | 68.4 | 63.6 |
| 4 | 71.7 | 65.4 |
| 5 | 73.0 | 68.3 |
| 6 | 75.3 | 70.1 |
| 7 | 77.8 | 72.4 |
| 8 | 79.8 | 72.9 |
| 9 | 82.1 | 75.2 |
| 10 | 84.0 | 79.1 |

Baseline main private memory was **66.05/64.58 MiB**. Cycle/pair two to ten rose **17.126/17.344 MiB**. Descriptive median pairwise slopes across cycles/pairs 2–10 were **2.181/2.109 MiB per group**. The full result agrees with the previous two ten-cycle runs. Growth also occurs without unlocking or paging a catalogue, so large-catalogue preparation is not necessary for this signal. These are not allocation costs per Session: the control performs two ordinary pause/resume transitions per group instead of one, and has much less allocation and collection pressure. The prompt can also perform Touch ID availability checks involving the synthetic header/lease; this is not a session-only allocation microbenchmark. The retry also includes the fixed diagnostic observers described below.

All ten post-close listener snapshots in each completed run exactly matched that run's baseline. The full baseline totals were app **12**, powerMonitor **1**, IPC event listeners **44**, ordinary window **18**, and ordinary WebContents **21**. The retry's extra fixture observers account for totals **13/4/44/19/22**. Selected before-quit, suspend, lock-screen, shutdown and password-cancel counts likewise remained at baseline. This is evidence against accumulating listener counts in the observed emitters, not proof that every callback identity or invoke handler was released. Successful reopening additionally exercised availability of the singleton password/gallery IPC registrations.

Weak observations at every completed group found all previously observed Session and window wrappers still reachable: both runs finished with **20 Sessions and 20 BrowserWindows**. The full run retained **10 WebContents wrappers and zero menus**; its aggregate WebContents metric does not distinguish password from gallery wrappers. The control retained **18 WebContents and 18 menu wrappers** at the final checkpoint; its first pair's contents and menus had already been collected. Full-run post-lock heap readings stayed **9.2–10.2 MiB**, while control readings ranged **9.4–13.2 MiB**, consistent with different collection behavior. Full external allocations stayed about **4.03 MiB**; control readings were **3.97–4.02 MiB**.

These are destroyed-window/main-process wrapper observations, not surviving renderer processes. No retired private renderer appeared at any of the **120 checkpoints** in the completed runs. WeakRef survival does not identify an external root, establish irreclaimability or measure the retained native/JavaScript allocation size. Collection of other objects does not prove every surviving object was eligible for collection.

### Checks and incomplete control

The full run completed **600 paging transitions**, with stable decoded final pages, bounded 48-card publication and no wrong publications or retained old image sources. It observed **17 transient image-error events**; individual causes and same-element recovery were not attributed. Lock-to-ordinary-restoration took **32.1–48.1 ms**. The control completed all **20 actual cancellations**, with restoration times **16.9–462.4 ms**. Both passed isolation, sandboxing, distinct nonpersistent sessions, zero observed private disk cache, ordinary restoration and no private recent-document writes. Both samplers reported zero errors. Encrypted data and package identities were unchanged; **3,952 persistent file checks** passed configured UTF-8/UTF-16LE canaries.

An earlier control, `tmp/private-package-memory-01nXo5`, completed eight reported pairs and then encountered an unexpected host `will-quit` during the next idle period. Its last completed private-memory reading was **74.91 MiB**. It did not reach final scans or completed-report validation and is excluded from the paired statistics above. Source review found no direct quit path from normal password cancellation. The initiating event remains unknown; the successful retry does not resolve that interruption.

Before retrying, the fixture gained numeric observers for before-quit, system suspend/lock/shutdown, ordinary-window closure and renderer exit, plus fixed source/reason IDs. These observers neither prevent events nor replace production handlers; their counts are included in the retry baseline. All lifecycle counters were zero before intentional final shutdown in the successful retry. The existing unexpected-quit failure guard was retained. After measurement, the fixture's failure-only diagnostic snapshot was guarded against early-module initialization failures, and unmatched quit-source observations now reset to unknown; syntax was rechecked. The exact measured retry driver is preserved in the stage directory. No full production regression suite or new packaging was required for these benchmark-only changes.

### Interpretation and next bounded experiment

No observed listener-count accumulation explains the growth. Retired session/window wrappers survive and a similar private-memory trend occurs with password cancellation alone. This narrows the investigation to shared session/window setup and retirement, ordinary transition work, collection/allocator behavior and instrumentation; it does not isolate one allocation owner or prove an unbounded leak.

Source inspection still identifies installed permission/request/protocol callbacks that reference the closed browser/hub. Clearing `browser.#window` breaks that explicit field path, and lifecycle/IPC disposal is present. Some other callbacks created in the same initializer explicitly capture local window values; registration helpers separately capture the supplied contents. Whether shared lexical contexts retain those values requires a controlled test; it is not established by source inspection.

The next narrow comparison is to move session-callback and playback-callback construction out of the initializer's window-local scope, preserving callback logic, registration order, fail-closed state checks and cleanup timing. Re-run the same weak observations and memory comparison to distinguish wrapper reachability from allocation reduction. Keep permanent denial handlers, fresh partitions, cancellation, cache clearing and ordinary admission protections intact. Track the unexplained control quit separately. No production fix is claimed, and nothing was installed, committed, pushed, promoted or published.

## Callback construction scope comparison — 18 October 2026

### Change and build provenance

Constructing persistent session and playback callbacks outside the window initializer reduced reachable destroyed-window wrappers in the matched full-hub run from **20 to 10**, but **did not reduce measured post-lock memory growth**. The narrow refactor remains on the development branch; it is not a demonstrated fix for the retained-memory trend.

`PrivateHubBrowser.configureSessionCallbacks()` now constructs the existing session callbacks in a separate synchronous method. `createPlayback()` separately constructs the playback failure callback. Callback bodies and registration order are unchanged. Fresh partitions, permanent denial handlers, permission and request checks, cancellation, destructive retirement, cache clearing and ordinary admission/restoration remain intact. The protocol continues to use its existing handler factory. No retired handler was removed or session reused.

| Build field | Value |
| --- | --- |
| Repository root | `.` |
| Origin | `https://github.com/sebiimaks/Theatrum-Ex-Machina.git` |
| Branch | `private-hubs` |
| Full HEAD | `bdaa60b1bd59140c106059cb0dca29eeb27ec77a` |
| Worktree state | Dirty; earlier pending work preserved, plus this refactor and its regression test |
| Release designation | `vha.releaseWorktree=false` |
| Artifact | `./release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app` |
| Archive SHA-256 | `4e4f4b11f1e25eadaa1bb3c2f370e3150094571fa5acd5ab8ad10a6235a1cc17` |

Exact local test-build command, run from the repository root:

```sh
test ! -e release-test-private-callback-scope && THEATRUM_PRIVATE_TEST_OUTPUT=release-test-private-callback-scope TMPDIR="$PWD/tmp/private-callback-scope-stage/temp" npm_config_cache="$PWD/tmp/npm-cache" ELECTRON_BUILDER_CACHE="$PWD/tmp/electron-builder-cache" CSC_IDENTITY_AUTO_DISCOVERY=false npm run electron:mac:private:test > tmp/private-callback-scope-stage/build.log 2>&1
```

This is an unsigned local test package. The old comparison app remains at `release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app`, with archive SHA-256 `30066f65451d3e28a279cc85a44b10d6d887919d45d70e1915f313d4aba9dad8`. Comparing all **933 archived files** found exactly one content change, `node/private-hub-browser.js`, with no added or removed entries. Electron executable/framework and unpacked UI assets matched. The rebuilt native helpers have identical code/data sections; their UUID/link-edit/signature metadata differs. The only plist change is archive integrity metadata. This is a controlled implementation comparison, not a claim that every package byte matches.

### Matched measurements

The old and new full-hub runs use the same unchanged five-file benchmark driver, separate seed processes, synthetic workspace profiles and a 100,000-entry hub with 960 previews. Each performs ten native password/gallery/page/Lock cycles, 60 rapid paging transitions per cycle, a 20-second ordinary baseline and 0/2/5/10/20/30-second post-close readings. The additional new-build control performs twenty actual empty-password Cancel clicks, grouped into ten pairs. All three use the same fixed diagnostic observers and driver hashes. No forced collection, heap dump or production policy override was used. These are repeated warmed-file workloads, not cold-machine tests.

Exact commands, run sequentially from the repository root:

```sh
node bin/benchmark-private-package-memory.mjs './release-test-private-packaged-memory/mac-arm64/Theatrum Ex Machina.app' 100000 10 full > tmp/private-callback-scope-stage/before-full.log 2>&1
node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 full > tmp/private-callback-scope-stage/after-full.log 2>&1
node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 cancel > tmp/private-callback-scope-stage/after-cancel.log 2>&1
```

Fixtures are `tmp/private-package-memory-Wb4OwC`, `tmp/private-package-memory-KeDaue` and `tmp/private-package-memory-sxEumN`. Measured periods lasted **374.1/374.2/326.9 seconds**. Main-process reported private memory, in MiB, 30 seconds after each Lock or cancellation pair:

| Completed cycle / pair | Before: full hub | After: full hub | After: two cancelled prompts |
| ---: | ---: | ---: | ---: |
| 1 | 71.0 | 74.5 | 66.0 |
| 2 | 67.5 | 67.0 | 63.0 |
| 3 | 69.9 | 69.7 | 65.2 |
| 4 | 71.6 | 74.5 | 67.0 |
| 5 | 74.2 | 74.1 | 68.7 |
| 6 | 76.3 | 76.1 | 72.0 |
| 7 | 78.8 | 78.9 | 73.5 |
| 8 | 80.2 | 80.8 | 74.4 |
| 9 | 82.8 | 83.0 | 76.5 |
| 10 | 84.5 | 85.1 | 79.2 |

Full-hub baseline main private memory was **64.70/64.69 MiB**. Cycle two to ten increased **16.985/18.079 MiB**, with descriptive median pairwise slopes over cycles 2–10 of **2.142/2.220 MiB per cycle**. This pair shows no reduction in the retention trend; its small difference does not establish a regression. Full-run post-lock JavaScript heap stayed **9.1–10.4 MiB**, and external allocations stayed about **4.03 MiB**.

Sampled aggregate working-set peaks were **1112.1/1033.3 MiB** and main lifetime RSS peaks were **818.8/800.4 MiB**. The lower sampled peak is not evidence of reduced post-lock retention. Aggregate counters double-count shared pages, omit unreported/helper processes and include fixture overhead; allocation ownership and physical-memory erasure remain unproven.

The new cancellation control began at **64.22 MiB** and grew **16.234 MiB** across pairs two to ten, with a descriptive slope of **1.946 MiB per pair**. The preceding stage's old-build cancellation control grew **17.344 MiB**, slope **2.109**. That historical comparison uses the same fixed observation set but predates failure-only diagnostic guard hardening; it is not a fourth freshly matched run. Full and cancellation workloads also have different collection pressure and ordinary pause/resume counts, so none of these slopes is a measured per-session allocation cost.

### Reachability, behavior and privacy checks

Final weak-reference counts after ten groups:

| Run | Sessions | Destroyed-window wrappers | WebContents wrappers | Menu wrappers |
| --- | ---: | ---: | ---: | ---: |
| Before: full hub | 20 | 20 | 10 | 0 |
| After: full hub | 20 | 10 | 10 | 0 |
| After: cancelled prompts | 20 | 18 | 18 | 18 |

In the full comparison, window counts changed from two per cycle to one per cycle. Session counts remain two per cycle; contents counts remain one per cycle, and menus zero. These aggregate window/contents counts do not identify whether the surviving wrapper belongs to a prompt or gallery. WeakRef survival does not establish an external root, irreclaimability or retained allocation size. Different collection pressure also limits comparison with cancellation.

Every observed post-close listener dictionary matched its own baseline: app **13**, powerMonitor **4**, IPC event listeners **44**, ordinary window **19**, and ordinary contents **22**; selected lifecycle-channel counts also matched. These include fixed fixture observers and do not enumerate invoke handlers or compare callback identities. No retired renderer remained at any of **180 checkpoints** across the three new runs. No sampler or unexpected lifecycle event was recorded before intentional final shutdown. The preceding stage's unexplained control quit remains unresolved.

Both full runs completed **1,200 combined paging transitions** with bounded card publication, no wrong publications or retained old image sources, and decoded final visible pages. Image-error events were **1/12**; individual causes and same-element recovery remain unattributed. Lock-to-ordinary-restoration took **34.8–54.9/37.9–47.6 ms**. The new control completed twenty cancellations in **17.4–438.8 ms**. All **60 private sessions** passed distinct-session, sandboxing, nonpersistence and cache checks; ordinary restoration and no private recent-document writes passed. Encrypted data and package identities remained unchanged, and **5,930 persistent file checks** passed configured canaries.

A new regression test invokes retired permission, capture, download, request, header and protocol callbacks after closing and again while a replacement gallery is open. It checks denial, stripped sensitive headers, exactly-once callback completion and the replacement gallery's continued fullscreen authorization. **282 targeted tests** passed across browser, protocol, playback, password, opening, application workspace, native menu and packaging suites. The native browser privacy suite passed both phases, **18 scans / 344 profile files / 2,584 encrypted-file checks**, and zero observed TCP/HTTP/WebSocket/UDP connections. Package startup and license verification also passed. Touch ID coverage uses the existing synthetic provider; interactive biometric acceptance remains deferred.

### Interpretation and remaining investigation

The scope change improves observed window-wrapper collection but does not explain or remove the smaller post-lock memory trend. Permanent session callbacks still intentionally reference fail-closed authority; no evidence justifies removing them. Read-only review found playback disposal and gallery IPC/listener disposal in place, but did not establish the root for the remaining window/contents wrappers or native allocations.

The next bounded diagnostic should classify existing weak window/contents observations by prompt and gallery, then distinguish session/native retention from window and ordinary-transition overhead with matched controls. Preserve fresh partitions, denial handlers and real cancellation/cleanup in those controls. Do not infer a native leak, plateau or secret erasure from the current counters.

Preflight, original pending-file hashes, callback-before source, package comparison, exact commands, test logs, raw-result references and computed summaries are retained under `tmp/private-callback-scope-stage`. Unrelated pending files and the benchmark driver were preserved. No commit, push, promotion, publication or installed-app replacement occurred.

## Prompt and gallery retention controls — 27 October 2026

### Scope and controls

Preflight confirmed `.`, branch `private-hubs`, full HEAD `bdaa60b1bd59140c106059cb0dca29eeb27ec77a`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty with earlier pending changes preserved, and `vha.releaseWorktree=false`. This stage changes benchmark diagnostics and documentation only. Production callbacks, denial handlers, session isolation and cancellation remain unchanged.

The existing unsigned test app at `./release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app` was reused; no new package was built or installed. Its archive SHA-256 is `4e4f4b11f1e25eadaa1bb3c2f370e3150094571fa5acd5ab8ad10a6235a1cc17`. All 26 recorded package materials matched before and after measurement. The preceding section records its original build command and provenance.

The existing weak observations now distinguish password-prompt and gallery windows, contents and menus. Each weak target is tested once synchronously after the final memory reading, retaining only numeric counts. No additional strong reference or observer was added to production objects. The first two workloads remain unchanged: ten 100,000-entry open/page/Lock cycles, and ten pairs of real empty-password cancellation through the complete ordinary application transition.

A third workload uses the real packaged `PrivateHubBrowser.requestPassword()` in a separate synthetic process with **no ordinary renderer or opening/application coordinator**. Each prompt uses a fresh AbortController, actual Cancel button, default standalone lifecycle protections and the existing cleanup barrier; no next prompt starts until cleanup completes. Authority callbacks are constructed in a helper outside the scope holding window locals. The real `PrivateHubStore.touchIdAvailable()` callback and native provider are supplied, matching the availability operation used by the application. Numeric counters recorded **20 started/20 settled queries**, with none pending at each post-close observation. This does not exercise biometric unlock or enrollment.

The standalone control removes ordinary startup/renderer, application transitions and the opening coordinator together. Its lifecycle ownership, allocation pressure and baseline differ, so it is not a pure Session allocation measurement or an isolated test of pause/resume. No ordinary renderer is left active behind a private prompt. Production module exports, permissions, protocol handlers, fresh partitions and cleanup are not replaced. No forced collection, heap dump, cache eviction or signing change was used.

A one-pair standalone smoke test passed first in `tmp/private-package-memory-8GggDe`. Before the measured runs, the diagnostic added unexpected-quit failure-delivery protection and availability counters; that smoke is excluded from comparative statistics. All three measured runs use the same frozen six-file driver hash set and untouched package payload, separate seed processes and workspace-only synthetic data. Files are warmed by seeding and verification. Baselines last 20 seconds; each group has post-close readings at 0/2/5/10/20/30 seconds.

Exact commands, sequentially from the repository root:

```sh
node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 full > tmp/private-capsule-retention-stage/full.log 2>&1
node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 cancel > tmp/private-capsule-retention-stage/cancel.log 2>&1
node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 capsule > tmp/private-capsule-retention-stage/capsule.log 2>&1
```

Fixtures: `tmp/private-package-memory-mbR4w6`, `tmp/private-package-memory-G5VR7y`, `tmp/private-package-memory-mitCk7`. Measured durations: **374.0/327.1/322.7 seconds**.

### Measurements

Main-process reported private memory in MiB, 30 seconds after each group:

| Completed group | Full hub | Application cancellation pair | Standalone prompt pair |
| ---: | ---: | ---: | ---: |
| 1 | 73.2 | 64.4 | 47.1 |
| 2 | 66.2 | 62.2 | 45.7 |
| 3 | 70.5 | 63.7 | 48.3 |
| 4 | 70.4 | 65.5 | 50.3 |
| 5 | 73.2 | 68.9 | 52.8 |
| 6 | 75.1 | 70.5 | 53.7 |
| 7 | 77.8 | 71.5 | 56.7 |
| 8 | 80.0 | 73.3 | 58.3 |
| 9 | 82.8 | 75.0 | 59.1 |
| 10 | 84.4 | 78.5 | 61.0 |

Baseline private memory was **65.75/64.89/28.99 MiB**. Growth from group two to ten was **18.142/16.297/15.266 MiB**, with descriptive median pairwise slopes over groups 2–10 of **2.301/1.914/1.884 MiB per group**. These are workload comparisons, not per-session costs or long-term leak/plateau predictions. The standalone baseline must not be compared directly with a process that has loaded the full ordinary application.

Final weak-reference counts, shown as **prompt/gallery**:

| Workload | Sessions | Destroyed-window wrappers | WebContents wrappers | Menus |
| --- | ---: | ---: | ---: | ---: |
| Full hub | 10/10 | 0/10 | 0/10 | 0/0 |
| Application cancellation | 20/0 | 18/0 | 18/0 | 18/0 |
| Standalone prompts | 20/0 | 18/0 | 18/0 | 18/0 |

The full-hub observations identify the surviving window and contents wrappers as gallery objects; prompt window and WebContents wrappers are collected. This classifies their type, not their retaining owner. Source review found no explicit benchmark-owned strong retired-window collection: window/session locals are cleared before idle, stored reports contain only numeric/boolean values, and the process sampler stores numeric process records. Electron internals, promise/async contexts and other instrumentation effects remain possible contributors. WeakRef survival does not prove irreclaimability or the size of retained native allocations.

Full-hub post-close heap readings were **9.2–10.5 MiB**; application cancellation **9.5–13.2 MiB**; standalone **6.7–8.8 MiB**. Sampled aggregate working-set peaks were **1120.5/647.2/409.9 MiB**. Shared-page double counting, omitted helper/OS processes, sampling gaps and fixture overhead still limit these counters. They do not establish physical-memory erasure.

### Checks and interpretation

Every post-close listener snapshot matched its own baseline; standalone and full-host baselines differ by construction. No private renderer remained at any of **180 checkpoints**. All **60 private sessions** passed freshness, sandboxing, nonpersistence and cache checks. The full run completed **600 paging transitions**, bounded card publication and decoded final pages, with **2 transient image-error events** whose individual causes remain unattributed. Lock-to-ordinary-restoration was **30.8–47.1 ms**; application cancellation **20.5–472.3 ms**; standalone cancellation through cleanup **10.2–31.0 ms**. The latter has no ordinary workspace to restore.

Encrypted contents and original/copied package identities remained unchanged. **5,902 persistent-file checks** passed configured UTF-8/UTF-16LE canaries across the three measured runs. No sampler or unexpected lifecycle event was recorded. The earlier October 18 control interruption remains unresolved. Benchmark syntax, whitespace, source/package identities and independent review passed. No production regression suite or packaging was repeated because production behavior did not change.

The standalone control reproduces a similar smaller growth signal without loading the ordinary renderer or opening/application coordinator. Those components are therefore not necessary for growth in this workload. This does not prove that all three signals have the same allocation owner, nor exclude an additional contribution from the full application. The protected prompt/session, native window, availability/header-lease work and runtime bookkeeping remain included.

The next bounded comparison should run the same availability queries and confirmed header-lease cleanup without creating private windows, alongside a fresh standalone-prompt control. This can separate that work from session/window setup before choosing a production correction. The typed observation narrows the gallery-wrapper question; it does not establish that those wrappers explain process-memory growth. Any further control must preserve permanent denial handlers, fresh partitions, real cancellation and cleanup barriers. No production memory fix is claimed at this stage.

Preflight, initial pending-file hashes, prior driver/doc copies, frozen driver identities, exact commands, smoke and measured logs, result references and summaries are retained under `tmp/private-capsule-retention-stage`. No commit, push, promotion, publication or installed-app change occurred.


## Availability work without private windows — 30 October 2026

Running the real availability/header/lease work without private windows **did not reproduce the retained-memory trend**. From pair two to ten, main-process reported private memory grew **0.234 MiB** without windows and **16.312 MiB** with protected prompts. This narrows the next investigation to window/session lifetime, their callbacks, and runtime/allocator bookkeeping. It does not identify a unique allocation owner or establish an unbounded leak.

### Scope and provenance

Preflight confirmed `.`, branch `private-hubs`, HEAD `b7bb257c9b511f2aab82e051124394a6c68debb0`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty with 46 previously pending files. This stage changes two benchmark drivers and these investigation records only. Production privacy code, permanent denial handlers, session freshness, admission checks, cancellation and cleanup remain unchanged.

The existing unsigned test package at `release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app` was reused for both runs; no package was rebuilt. Its archive SHA-256 remains `4e4f4b11f1e25eadaa1bb3c2f370e3150094571fa5acd5ab8ad10a6235a1cc17`. The original build provenance and exact packaging command are recorded in the October 18 callback-scope section above. The current diagnostic HEAD identifies the driver checkout, not a rebuild of that older package. The five exercised browser/store/lease/provider/protocol modules match the checkout's existing compiled modules byte-for-byte.

### Matched controls

The new `availability` mode calls the packaged `PrivateHubStore.touchIdAvailable()` twice per pair with fresh abort controllers and the real native provider. Both runs await the production store's `finally`/lock barrier, including helper closure and descriptor cleanup. Numeric observations around the real provider confirm that every query reached native availability after header validation. The unsigned provider returned `unavailable` for all twenty calls in each run; this does not test signed-app availability, biometric authentication or enrollment.

The fresh `capsule` control uses real protected password windows, default lifecycle handlers and actual Cancel-button clicks. It now explicitly waits for query completion before each cancellation, matching the completed-query workload of the no-window control. That timing refinement and shared query helper mean these are newly matched controls; the October 27 cancellation run is historical context, not an otherwise identical third run.

Creation observers record windows, WebContents and sessions without retaining those objects. No ordinary renderer or opening coordinator is loaded in either control. After each measured interval ends, a real independent lease acquisition/release confirms that the OS lease is available again. The persistent empty lock inode is retained. No private callback, module export, native provider result, permission policy or cleanup implementation is replaced. No forced collection, heap dump or cache eviction is used.

Both one-pair smoke controls passed first (`tmp/private-package-memory-TvWrPq` and `tmp/private-package-memory-ZIGwwN`) and are excluded from comparative statistics. The measured runs use identical frozen six-file drivers and unchanged package payloads, separate seed processes, synthetic 100,000-entry hubs with 960 previews, and workspace-only profiles. Each has a 20-second baseline and 0/2/5/10/20/30-second post-operation readings for each of ten pairs. Files are warm after seeding/integrity checks. The controls ran sequentially.

Exact commands from the repository root:

```sh
env TMPDIR="$PWD/tmp/private-availability-retention-stage/temp" node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 availability > tmp/private-availability-retention-stage/availability.log 2>&1
env TMPDIR="$PWD/tmp/private-availability-retention-stage/temp" node bin/benchmark-private-package-memory.mjs './release-test-private-callback-scope/mac-arm64/Theatrum Ex Machina.app' 100000 10 capsule > tmp/private-availability-retention-stage/capsule.log 2>&1
```

### Measurements

Fixtures are `tmp/private-package-memory-yFfw7c` and `tmp/private-package-memory-itgyr5`. Measured periods lasted **320.3/323.1 seconds**. Main-process reported private memory in MiB, 30 seconds after each pair:

| Completed pair | Availability without windows | Protected prompt pair |
| ---: | ---: | ---: |
| 1 | 28.14 | 47.28 |
| 2 | 26.25 | 45.67 |
| 3 | 26.58 | 47.20 |
| 4 | 26.41 | 49.39 |
| 5 | 26.41 | 51.84 |
| 6 | 26.95 | 53.08 |
| 7 | 26.88 | 56.31 |
| 8 | 26.72 | 57.39 |
| 9 | 26.52 | 60.95 |
| 10 | 26.49 | 61.99 |

Baselines were **29.14/28.75 MiB**. Descriptive median pairwise slopes over pairs 2–10 were **0.025/2.120 MiB per pair**. The no-window values vary within a narrow range after initialization, while the prompt result reproduces a roughly 16 MiB increase. These are bounded workload measurements, not per-session allocation costs or plateau predictions.

Post-operation JavaScript heap ranges were **5.22–6.20/6.21–8.79 MiB**, and external allocations **2.67–2.71/3.94–4.05 MiB**. Sampled aggregate working-set peaks were **215.3/415.2 MiB**. Shared-page double counting, omitted OS/helper processes, sampling gaps and diagnostic overhead limit aggregate metrics; they do not establish allocation ownership or physical-memory erasure.

### Cleanup and interpretation

Both runs completed **20 started/20 settled native availability calls**, with none pending at the post-operation observations. The no-window run created **zero windows, WebContents or sessions**. The prompt run created **20 protected windows and WebContents**, with 20 distinct nonpersistent private sessions plus one default-session creation observed during the fixture's isolation comparison. Every private window passed sandbox, context-isolation, no-Node, nonpersistent-session and empty-cache checks. All twenty actual cancellations completed; cancellation-through-cleanup took **9.9–34.7 ms**. No retired renderer appeared at any of the **120 checkpoints**.

Every post-operation listener snapshot matched its baseline (app 11, powerMonitor 3, IPC event listeners 1). The prompt run's final weak observations found **20 private Session wrappers and 18 destroyed-window, WebContents and menu wrappers**; the no-window control observed none. WeakRef survival neither identifies their retaining owner nor measures their allocation size. It is not proof of irreclaimability.

Package and encrypted contents remained unchanged; **3,882 persistent-file inspections** passed configured UTF-8/UTF-16LE canaries. No sampler or unexpected lifecycle events were recorded. The earlier unexplained control quit remains unresolved. Diagnostic syntax/whitespace, completed-report assertions, frozen driver identities and pending-file preservation checks passed. A full production regression run and new packaging were unnecessary because production behavior did not change.

The availability/header/lease workload alone does not account for the growth reproduced here. Interactions with windows and different allocation/collection pressure remain possible. The next bounded control should separate fresh Electron session construction from protected-window creation and retirement, retaining denial policies, real cleanup and synthetic data. Reusing retired private sessions or removing their denial handlers is not justified by this result. No production memory correction is claimed.

Preflight, original pending hashes, driver/doc snapshots, commands, smoke/measured logs, frozen identities and checked summaries are retained in `tmp/private-availability-retention-stage`. No commit, push, promotion, new build or installed-application replacement occurred.


## Session infrastructure without windows — 10 November 2026

Fresh protected sessions without windows reproduced a retained-memory trend: main-process reported private memory grew **14.000 MiB** from pairs two to ten, compared with **15.312 MiB** for real protected prompts. BrowserWindow creation, rendering and the application's browser-owner callbacks are therefore not necessary for growth in this diagnostic workload. This identifies a contributing workload, not an allocation-size breakdown or a complete explanation of full-hub retention. No production memory fix is claimed.

### Build and scope

Preflight confirmed the privacy development worktree with 46 pending files and an empty index. Only the two existing diagnostic drivers and investigation records changed in this stage. All 42 other pending files and eight production source sentinels remained byte-identical. The branch and HEAD did not change.

| Build field | Value |
| --- | --- |
| Repository root | `.` |
| Origin | `https://github.com/sebiimaks/Theatrum-Ex-Machina.git` |
| Branch | `private-hubs` |
| Full HEAD | `b7bb257c9b511f2aab82e051124394a6c68debb0` |
| Worktree state | Dirty; pre-existing work preserved |
| Artifact | `./release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app` |
| Archive SHA-256 | `a453ac311a71989143e3583ea83b0a6d5cecf176eab6cbee2df22364d5b9e9f8` |
| Runtime | Electron 42.11.1, macOS arm64; unsigned local test package |

The older callback-scope app and its two October 30 measured fixture directories were absent at this stage's start. Their summaries and records remain. A new test package was built for both current controls; it must not be described as the historical package or a production release. The five exercised browser/store/lease/provider/protocol modules match the historical recorded module hashes and current compiled files. Other package bytes are not asserted identical to the old bundle.

Exact build command, from the repository root:

```sh
test ! -e release-test-private-session-memory-20261110 && THEATRUM_PRIVATE_TEST_OUTPUT=release-test-private-session-memory-20261110 TMPDIR="$PWD/tmp/private-session-infrastructure-stage-20261110/temp" npm_config_cache="$PWD/tmp/npm-cache" ELECTRON_BUILDER_CACHE="$PWD/tmp/electron-builder-cache" CSC_IDENTITY_AUTO_DISCOVERY=false npm run electron:mac:private:test > tmp/private-session-infrastructure-stage-20261110/build.log 2>&1
```

Packaging and source-archive creation completed, but the command's GUI verification subprocess aborted inside the sandbox. The same artifact then passed the approved verification outside the sandbox:

```sh
env TMPDIR="$PWD/tmp/private-session-infrastructure-stage-20261110/temp" node bin/verify-packaged-app.mjs './release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app' > tmp/private-session-infrastructure-stage-20261110/package-verification.log 2>&1
```

The focused browser and protocol suites passed **118 + 18 tests**. Existing Angular build warnings concerned unused compilation inputs and a CommonJS optimization bailout. Nothing was installed, committed, pushed, promoted or published.

### Controls

The new `sessions` control creates two never-used in-memory, cache-disabled partitions per pair. It installs permanent deny handlers for permissions, device/display access, downloads and all requests, plus header scrubbing, offline emulation and the verified unusable proxy. It registers the packaged unlock protocol behind a minimal revocable lifetime token, performs the entry HEAD check and one real header/lease/native availability query, then revokes authority before cleanup. All six production-equivalent session cleanup operations start independently and are awaited through `allSettled`. A revoked HEAD check confirms rejection; cache size remains zero and the protocol/download guards stay installed. No window, WebContents, ordinary renderer or application coordinator is created. Only weak session observations survive the operation.

This is a diagnostic analogue of session infrastructure, not the exact production `PrivateHubBrowser` callback graph. Its callbacks do not capture a browser owner. The extra revoked-HEAD and protocol-registration checks also differ from the prompt flow. The companion `capsule` control runs real packaged protected prompts, completes availability queries, clicks Cancel, and awaits production cleanup. Permanent protections and fresh partitions remain intact in both modes.

Both one-pair smokes passed (`tmp/private-package-memory-3Vrp2Q` and `tmp/private-package-memory-6jPUqk`), then the measured runs used the same frozen six-file drivers and unchanged new package payload. Each has a separate seed process, synthetic 100,000-entry hub with 960 previews, workspace-only profiles, 20-second baseline and 0/2/5/10/20/30-second post-pair readings. These controls read the header, not the decrypted catalogue or previews. Files are warm after seeding/integrity checks. Runs were sequential; no forced collection, heap dump, cache eviction or runtime-policy override was used.

Exact measured commands:

```sh
env TMPDIR="$PWD/tmp/private-session-infrastructure-stage-20261110/temp" node bin/benchmark-private-package-memory.mjs './release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app' 100000 10 sessions > tmp/private-session-infrastructure-stage-20261110/sessions.log 2>&1
env TMPDIR="$PWD/tmp/private-session-infrastructure-stage-20261110/temp" node bin/benchmark-private-package-memory.mjs './release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app' 100000 10 capsule > tmp/private-session-infrastructure-stage-20261110/capsule.log 2>&1
```

### Results

Fixtures: `tmp/private-package-memory-WRsGf1` and `tmp/private-package-memory-SoO9Gc`. Measured durations: **320.5/322.9 seconds**. Main private memory in MiB, 30 seconds after each pair:

| Completed pair | Protected sessions without windows | Real protected prompts |
| ---: | ---: | ---: |
| 1 | 34.89 | 47.28 |
| 2 | 33.97 | 45.91 |
| 3 | 35.69 | 47.80 |
| 4 | 37.58 | 49.13 |
| 5 | 39.30 | 52.25 |
| 6 | 40.92 | 53.53 |
| 7 | 43.13 | 56.17 |
| 8 | 44.80 | 57.13 |
| 9 | 46.92 | 59.03 |
| 10 | 47.97 | 61.22 |

Baselines were **28.89/29.08 MiB**. Descriptive median pairwise slopes over pairs 2–10 were **1.805/1.909 MiB per pair**. These are bounded measurements, not per-session allocation costs or plateau predictions. Post-operation JS heap ranges were **5.96–7.46/6.21–8.87 MiB**; external allocations were **3.91–3.95/3.94–4.05 MiB**.

Both runs completed twenty genuine native availability calls, all unavailable in this unsigned build. Each created twenty fresh private sessions plus one lazily instantiated default session used only for the isolation comparison. The session control created zero windows/WebContents and completed **120 counted cleanup operations**; the prompt control created and destroyed twenty of each. No retired renderer remained at any of **120 post-operation checkpoints**. Listener counts matched each baseline throughout. Final weak Session counts were **20/20**; prompt window/WebContents/menu wrapper counts were **18/18/18**. Weak reachability does not measure retained size or establish its owning path.

All package/encrypted identities and **3,900 persistent-file inspections** passed configured UTF-8/UTF-16LE canaries. Final independent OS lease acquisition/release succeeded in both runs. No sampler or unexpected lifecycle event occurred. Scans do not prove memory erasure or absence of transformed data; unsigned availability does not test biometric authentication/enrollment. The older unexplained control quit remains unresolved.

### Runtime ownership and next step

The pinned Electron source gives a concrete native ownership path: nonpersistent `fromPartition()` uses the same context registry as persistent partitions, with an in-memory flag. The API's context-to-Session backlink is weak, so this alone does not identify JavaScript wrapper roots. [Session implementation](https://raw.githubusercontent.com/electron/electron/v42.11.1/shell/browser/api/electron_api_session.cc)

The registry owns each native context through a `unique_ptr`; creation adds a context per partition key, while `DestroyAllContexts()` clears the registry. Normal shutdown invokes that operation after JavaScript teardown. [Context implementation](https://raw.githubusercontent.com/electron/electron/v42.11.1/shell/browser/electron_browser_context.cc), [shutdown implementation](https://raw.githubusercontent.com/electron/electron/v42.11.1/shell/browser/electron_browser_main_parts.cc)

Together, source and measurements support process-lifetime native session infrastructure as a retention mechanism. They do not prove it owns every measured byte, explain all full-hub retention or show retained plaintext. The controls differ in callback ownership, rendering and collection pressure, so their difference is not a pure window allocation cost.

The next bounded experiment should compare short fresh-process groups, completing normal protected cleanup and verifying every child/helper exits before the next group. This can test whether a process boundary bounds accumulation; it also releases allocator and other runtime state, so it will not isolate context bytes. Any production subprocess design would require separate authority, lifecycle and failure-recovery checks. Retired sessions must not be reused, permanent denial handlers must stay installed, and internal context-destruction APIs must not be invoked to force a result.

Preflight, pending/production hashes, source review, commands, build/smoke/measured logs, result summaries and verification are under `tmp/private-session-infrastructure-stage-20261110`. No production source changed.


## Bounded process lifetimes — 10 November 2026

Short fresh-process groups prevented cumulative growth across the tested **protected-prompt/session workload**. The continuous process grew **16.375 MiB** from pair two to pair ten and ended at **61.50 MiB**. Five processes running two pairs each ended within **45.33–46.06 MiB**, a **0.734 MiB** spread. Both conditions completed twenty real prompt cancellations. This supports a process boundary for this reproducible retention workload; it does not establish full-gallery behavior, plaintext erasure or a ready production subprocess design.

### Scope and package provenance

Preflight confirmed `.`, branch `private-hubs`, full HEAD `b7bb257c9b511f2aab82e051124394a6c68debb0`, origin `https://github.com/sebiimaks/Theatrum-Ex-Machina.git`, dirty with 46 pending files and an empty index. This stage changes the two existing memory diagnostic drivers and investigation records. The other 42 pending files and eight production source sentinels remain byte-identical.

The existing unsigned local test package at `./release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app` was reused. Its archive SHA-256 remains `a453ac311a71989143e3583ea83b0a6d5cecf176eab6cbee2df22364d5b9e9f8`. Its build command, dirty source identity and verification are recorded in the immediately preceding November 10 section. There was no new package build, installation, commit, push, promotion or publication. Fixture copies retain the original verified payload, binaries and unpacked assets; the diagnostic launcher is separate and no fuse is changed.

### Matched workload and exit barriers

Both conditions use the same frozen six-file diagnostic set, real packaged protected prompts and completed native availability/header/lease queries before actual Cancel clicks. The continuous condition runs ten pairs in one process; the bounded condition runs five fresh processes with two pairs each. Each process has a 20-second baseline, and each pair retains the same 0/2/5/10/20/30-second idle measurements. Each condition seeds its synthetic 100,000-entry hub and 960 previews once, in a separate process. The bounded groups reopen the **same encrypted fixture, profile and launcher**; no profile files are deleted and no cache is manually cleared between groups. These controls do not decrypt the catalogue or preview content. Files are warm after seeding/integrity checks.

A bounded numeric inventory records Electron-reported PIDs/creation times at baselines, active prompts and idle checkpoints, supplemented by known renderer PIDs. No process, window or session objects are retained by that inventory. After all private cleanup and the final independent lease release, the measured app calls normal `app.quit()`. The controller awaits its `ChildProcess` **close** event with code zero and no signal, then requires signal-zero checks to return `ESRCH` for every recorded PID before another group can start. A still-present or reused PID conservatively stops the sequence; recorded PIDs are never terminated by this check. The watchdog remains a failure path, not a successful restart mechanism. [Node child-process close semantics](https://nodejs.org/api/child_process.html#event-close), [signal-zero semantics](https://nodejs.org/api/process.html#processkillpid-signal)

Production helper spawning is unchanged. Each successful availability query awaits the store's final cleanup, including the lock helper's actual close event and parent descriptor closure. The independent final lease release does the same. Seed video-tool completion remains synchronous with checked status zero, and seed-main closure is confirmed by the controller. The PID inventory covers recorded Electron processes and renderers, not every possible operating-system service. No global process enumeration or inspection of personal data is used.

Private sessions remain fresh, nonpersistent and cache-disabled; permanent permission/request denials, sandboxing, context isolation, revocation and native cleanup are preserved. No forced collection, heap dump, internal context destruction or retired-session reuse occurs. Normal shutdown replaces the prior diagnostic's immediate `app.exit(0)` only after all measured cleanup; both current conditions use this same change. Historical measurements therefore provide context, not the current matched control.

### Commands and measurements

Both smokes passed: `tmp/private-package-memory-51NdmT` and `tmp/private-package-memory-NOCGQ1`. The second smoke includes two separate processes and the restart barrier. Measured commands from the repository root:

```sh
env TMPDIR="$PWD/tmp/private-process-lifetime-stage-20261110/temp" node bin/benchmark-private-package-memory.mjs './release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app' 100000 10 capsule 1 > tmp/private-process-lifetime-stage-20261110/continuous.log 2>&1
env TMPDIR="$PWD/tmp/private-process-lifetime-stage-20261110/temp" node bin/benchmark-private-package-memory.mjs './release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app' 100000 2 capsule 5 > tmp/private-process-lifetime-stage-20261110/bounded.log 2>&1
```

Fixtures: `tmp/private-package-memory-KWZMd3` and `tmp/private-package-memory-kVujX1`. Main-process reported private memory in MiB, 30 seconds after each pair:

| Fresh-process group | Cumulative completed pairs | Fresh baseline | After local pair 1 | After local pair 2 | Continuous process at same cumulative pair |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2 | 28.95 | 47.95 | 45.84 | 45.13 |
| 2 | 4 | 29.17 | 47.30 | 45.33 | 49.94 |
| 3 | 6 | 28.88 | 47.28 | 45.91 | 54.50 |
| 4 | 8 | 29.02 | 48.14 | 46.06 | 57.64 |
| 5 | 10 | 29.14 | 47.97 | 45.75 | 61.50 |

The continuous baseline was **28.99 MiB**. Bounded endpoints changed **-0.094 MiB** from the first group to the fifth; their median was **45.84 MiB**. These bounded observations are not a general per-process memory requirement or long-run plateau guarantee. The fresh-process values are separate live processes, not measurements of erased memory in the previous process.

Measured intervals totaled **322.7/403.2 seconds** (continuous/bounded). Baseline waits total **20/100 seconds**; both have 300 seconds of post-pair idle. Grouping adds four startups, four baseline waits, extra final-lease checks and between-group hashing/scans. Startup and outside-measurement verification overhead are not normalized away, and this is not a startup-performance benchmark. Post-operation JS heap ranges were **6.22–8.80/6.20–7.72 MiB**. External allocation ranges were **3.94–4.05/3.94–4.05 MiB**. Existing sampling and shared-page limitations still apply.

### Validation and interpretation

The measured conditions completed **40 private sessions**, **40 real native availability queries**, **120 post-operation checkpoints** and **six final independent lease checks**. All availability results were unavailable in the unsigned build; signed biometric operations were not exercised. Listener counts matched every process baseline, all closed renderers were absent at checkpoints, and no sampler or unexpected lifecycle event occurred. All six measured main processes and both seed main processes closed successfully. **58 recorded measured-process identities** passed disappearance checks before completion or restart. Across seed and measured exits, the check itself took **0.07–0.21 ms** after child closure; this excludes shutdown time before close and is not a general shutdown latency claim.

All encrypted/package identities and **7,839 persistent-file inspections** passed configured UTF-8/UTF-16LE canaries. The grouped count includes repeated inspections of the reused profile and encrypted hub, not that many distinct files. The production cleanup methods were not replaced. Syntax, whitespace, completed-result assertions, frozen source/package identities, pending-file preservation and independent review passed. No unchanged production regression suite was rerun. The older unexplained control quit remains unresolved.

The result is consistent with the previously reviewed process-lifetime context registry: restarting the measured owner bounds accumulation in this workload. A process exit also discards other runtime and allocator state, so this does not isolate the number of bytes owned by contexts. It does not prove erasure from swap, GPU memory or operating-system diagnostics, and the diagnostic controller is not the production ordinary-app host.

The next acceptance step should apply the same bounded ownership model to full private-hub unlock, gallery paging, save and Lock cycles, checking persistence and normal-workspace restoration. A production design would additionally need authority handoff, process-exit confirmation, lock/quit races and failure recovery reviewed before integration. Existing privacy barriers must remain in place; neither session reuse nor removal of denial handlers is justified.

Preflight, original pending hashes, diagnostic snapshots, frozen identities, commands, smoke/measured logs, per-group process-exit records, checked summaries and preservation evidence are under `tmp/private-process-lifetime-stage-20261110`.


## Full-host save/Lock cycles across bounded process lifetimes — 12 November 2026

### Scope and method

This extends the prompt-only lifetime control to the packaged ordinary host and real private coordinator. Work stayed in `.`, branch `private-hubs`, HEAD `b7bb257c9b511f2aab82e051124394a6c68debb0`, with the existing dirty work preserved and the fork origin verified. No production source, installed application, release, branch or remote was changed. The experiment reused `release-test-private-session-memory-20261110/mac-arm64/Theatrum Ex Machina.app` (Electron 42.11.1, unsigned macOS arm64; original ASAR SHA-256 `a453ac311a71989143e3583ea83b0a6d5cecf176eab6cbee2df22364d5b9e9f8`). No new application build was made.

The new diagnostic `full-save` mode performs real password unlock, first-page image decoding, selection of synthetic video zero, a notes edit through the actual Save control, 60 rapid page changes, and the actual Lock control. It checks the previous saved note on each reopen, including across process boundaries. Each cycle checks ordinary-window/menu restoration, resumed admission, a non-inert ordinary renderer, empty private caches and destruction of private windows/renderers. Listener counts must return to that process's baseline. The existing fresh nonpersistent partition, sandbox, context isolation, no-Node and no-private-OS-history checks remain in place. No privacy policy, handler, retry/admission limit or cleanup method is replaced.

Both conditions use a synthetic 100,000-entry encrypted catalogue with 960 previews. One process runs ten cycles; five fresh processes run two cycles each. These are one continuous run and one sequential bounded series, without replication or randomized ordering. The same fixture and profiles are reused between bounded groups without clearing caches or deleting storage. A new process starts only after child close and disappearance of every recorded app/renderer PID. The full host reaches its real shutdown path, pauses `will-quit` only to verify ordinary settings and deliver numeric results, then quits normally. On subsequent launches the saved ordinary session is restored without a duplicate command-line open.

Each process has a 20-second baseline, and each lock has checkpoints at 0/2/5/10/20/30 seconds. Files are warm after seeding, verification and hashing; this is not a cold-cache or cold-start benchmark. Bounded runs include four extra startups and baseline waits, plus extra out-of-band authenticated reads and filesystem scans between groups. Total wall time and cache warming are not matched latency measures. The entire ordinary host is restarted here; this does **not** validate an always-running ordinary host with a separate private child.

### Encrypted persistence and preservation

A separate packaged verification process authenticates the catalogue before measurement and after each measured process exits. It checks the exact cumulative note revision and, after saving, the immediately preceding encrypted backup revision. After resetting only that note in memory, both whole-catalogue fingerprints must equal the original authenticated fingerprint. This covers all remaining entries, ordering, identifiers, locations, tags, ratings, history and other catalogue fields. Numeric ciphertext digests bind the parent's whitelist to the exact primary and backup records. Every other encrypted file, including previews, must remain byte-identical; the verifier itself must leave the inventory unchanged. Each reader locks the store and independently reacquires/releases its OS lease.

The ordinary fixture uses its normal durable schema. The real host may rotate its `.scaena.bak`, but both copies must decode exactly to the seeded catalogue; all ordinary previews and other files remain byte-identical. One initial smoke exposed ordinary schema normalization and another exposed the fixture's duplicate explicit/saved startup request. These were diagnostic assumptions, corrected without changing the app. The final two-process 1,000-entry smoke passed saved revisions 1/2, 120 page changes, persistence and exit checks before the measured runs.

### Measurements

Continuous fixture: `tmp/private-package-memory-8T5zzz`. Bounded fixture: `tmp/private-package-memory-NtUPH8`. Main-process reported private memory in MiB, 30 seconds after Lock:

| Fresh-process group | Cumulative cycles | Fresh baseline | After local cycle 1 | After local cycle 2 | Continuous at same cumulative cycle |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2 | 64.66 | 74.25 | 69.53 | 69.30 |
| 2 | 4 | 66.61 | 75.56 | 70.03 | 73.02 |
| 3 | 6 | 66.58 | 75.53 | 70.50 | 78.31 |
| 4 | 8 | 66.67 | 75.47 | 71.85 | 83.94 |
| 5 | 10 | 65.92 | 75.97 | 71.00 | 86.14 |

The continuous process's ten post-lock readings were **74.10, 69.30, 71.52, 73.02, 75.77, 78.31, 79.94, 83.94, 84.39, 86.14 MiB**. From cycle 2 to cycle 10 it changed **16.84 MiB**. Bounded endpoints ranged **69.53–71.85 MiB**, with a **2.31 MiB** spread and **1.47 MiB** first-to-last change. These are separate processes; they do not measure erased bytes in exited processes or establish a permanent plateau.

Measured intervals totaled **386.01/465.15 seconds** (continuous/bounded), including **20/100 seconds** of baseline waits and **300 seconds** of post-lock idle in each condition. Notes-save medians were **784.95/773.15 ms**; Lock medians were **44.12/39.59 ms**. These timings are descriptive, not evidence of a latency improvement from restarting. Post-lock JS heap ranges were **9.20–10.61/8.85–9.90 MiB**. Per-process lifetime peak RSS ranged **1510.34–1510.34/1329.33–1523.64 MiB**. Lifetime peaks are not post-lock retention, phase-specific peaks or simultaneous whole-application footprints; shared-page/sampling limitations still apply.

### Validation and remaining boundary

The measured conditions completed **20 encrypted notes saves, 1,200 page changes, 40 private sessions and 120 post-lock checkpoints**. Eight independent authenticated readers checked the two original catalogues and six process endpoints, including backup revisions and lease release. All listener baselines, menu/admission restoration, retired-renderer absence, sampler/lifecycle checks, package identities and UTF-8/UTF-16LE canaries passed. The 16 seed/verification/measured processes exited successfully; **74 recorded process identities** passed disappearance checks. App metrics cover observed Electron processes, not an exhaustive operating-system service census. **8011 persistent-file inspections** include repeated inspections of reused encrypted hubs and profiles, not that many distinct files. Biometric unlock was not exercised.

The result tests bounded lifetime under actual catalogue loading, editing and gallery work as well as prompt creation. Process exit clears other runtime/allocator state too, so this does not attribute all retained bytes to Electron's context registry or prove erasure from swap, graphics memory or OS diagnostics. No production process-lifetime change is included in this stage.

The next implementation boundary is an owned private process behind the existing ordinary transition coordinator: keep the ordinary PID/window alive; use generation-scoped status IPC; keep keys, passwords and catalogue data in the private process; and restore ordinary admission only after verified private shutdown. Parent/child menus, sleep/OS-lock, parent death, child crash, and save-in-flight cancellation need explicit fail-closed acceptance. Start with existing-hub unlock → page → save → Lock; conversion requires separate handoff review.

Preflight, original pending-file hashes, diagnostic snapshots, frozen identities, exact commands, smoke failures/corrections, measured logs, per-process exits, authenticated fingerprints and checked summaries are under `tmp/private-full-process-lifetime-stage-20261112`. Changes in this stage are limited to diagnostics and this validation record; pending production work remains unchanged and uncommitted.

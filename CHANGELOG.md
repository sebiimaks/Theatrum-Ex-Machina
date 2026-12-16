# Changelog

[Back to the user guide](./README.md)

Changes to Theatrum Ex Machina after the [Video Hub App baseline](https://github.com/whyboris/Video-Hub-App/commit/dcb3229). Expand a release or commit for details.

`v1.0.0` begins the independent Theatrum Ex Machina version line. Earlier entries preserve the fork's pre-1.0 development history.

<details open>
<summary><strong>v2.1.0 — Faster large hubs, privacy controls and safer recovery</strong></summary>

![Theatrum Ex Machina gallery with video details and hierarchical tags](./screens/20261216_main_hub.png)

### Before upgrading

- Mac users need **macOS 13 Ventura or later on Apple Silicon**. Quit the app and back up your catalogues and preview folders before updating.
- Existing `.scaena` hubs keep their format. Shared settings and saved folder permissions carry over from 2.0.1.

### Gallery and playback

- Large catalogues open faster, especially when videos share tags. Very large folders and catalogues can now open without an error during filter setup or folder display. Selecting one of two identical entries keeps the correct video selected after an edit.
- Press **Tab** to focus a preview. Use the **arrow keys**, **Home** and **End** to move, **Space** to select and **Enter** to play. In batch tagging mode, both keys toggle selection. In **Recently played**, keyboard focus follows the video when playback moves it to the top.
- **Cycle on hover** loops through frames in regular and compact views. Setting the default screenshot or starting playback from a frame uses the frame on screen.
- Automatic tags refresh after imports, renames, deletions and switches between hubs with the same name. Multi-word suggestions match filename separators. Word cloud counts repeated words and clears empty results.
- In **Settings → Maintenance**, reset the last played dates without clearing play counts. In **Catalogue editor**, change **Last Played** for individual videos or a group.

### Saving and recovery

- Changes arriving during a save stay marked as unsaved. Closing waits for the save and includes later edits. If a scan updates the catalogue while you close or switch hubs, finish scanning and try again.
- Backup recovery rechecks the files before replacing a damaged catalogue. If either file has changed since the prompt opened, reopen the catalogue to review it again.
- Saving, copying and opening a catalogue use the same 256 MiB file limit. An oversized save leaves the existing file and backup intact.
- On filesystems that support Unix permissions, new catalogues, backups, settings and metadata exports start with owner-only access. Saving an existing shared catalogue preserves read and write permissions when the owner and group match.

### Sources and previews

- The app checks several source folders at once and retries slow connections in the background. Switching hubs cancels pending checks for the previous hub.
- Reconnecting a moved folder preserves metadata, filmstrip counts and previews. Choose **Rescan** separately to check for changes. Scans show progress and support cancellation. A cancelled or incomplete scan no longer marks files missing based on partial results.
- Large imports reuse a list of known media locations to identify duplicates and recover metadata after moves and renames. A successful retry updates the import error tag count.

### Privacy and desktop integration

- On macOS and Windows, **Settings → Maintenance → Privacy** controls system recent documents and system thumbnail fallback. Both switches start off. The app warns you if a change applies only to the current session.
- Routine diagnostic messages omit media paths and catalogue details. Temporary playlists contain video paths and titles. The app now tries to remove them after a playback failure and on exit, as well as after the usual minute. Non-portable builds also check for stale playlists on startup.
- Linux dropdowns use contrasting backgrounds and text. Opening several local catalogue files from a file manager processes them in order. An explicit launch takes priority over the previously open hub.
- The catalogue editor waits for clipboard confirmation before showing “Copied”. Settings and gallery controls have improved keyboard navigation. All 20 bundled languages include gallery keyboard instructions and catalogue recovery messages.
- Updated Electron to 45.7.0, Angular to 21.2.27 and FFmpeg and FFprobe to 8.1.4. The bundled media tools have networking disabled.

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v2.0.1">v2.0.1</a> — 26 September 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/f6a6f792381cd4dc621525affea38694f90694b9"><code>f6a6f792</code></a> — <strong>Reduce thumbnail delays during background scans</strong></summary>
<p>Fixed thumbnail-loading delays caused by background folder scans, including initial gallery loading and newly visible thumbnails while scrolling. Thumbnail validation no longer waits behind those scans, while folder and media access protections remain in place.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/57572800f0d6abad63cd41ced49aeaedeb94ffdb"><code>57572800</code></a> — <strong>Use one application support folder and recover existing settings</strong></summary>
<p>On macOS, settings and the ordinary browser profile now use <code>~/Library/Application Support/Theatrum Ex Machina</code>. If no current settings file exists, the app recovers the newest valid shared settings from known older Theatrum Ex Machina and Video Hub App support folders. Existing settings take priority; catalogue files, video previews, and older support folders stay in place.</p>
<p>During settings recovery, existing folder and player permissions from the previous <code>theatrum-ex-machina</code> folder are preserved when the new folder has no permission store. Older Video Hub App preferences do not grant file access, so select your hub again if necessary. Keep older support folders until settings have been recovered and you have stopped using app versions that depend on them. Windows portable settings remain beside the portable app.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v2.0.0">v2.0.0</a> — 22 September 2026</strong></summary>

The current interface is shown below with a fictional catalogue and generated illustrations.

![Gallery with a selected clip and its details](./screens/20260921_main_hub.png)

<details>
<summary><strong>Reconnect source folders without reopening the catalogue</strong></summary>
<p>Folders reconnected while a catalogue is open now request access if they have not been approved before. Previously approved folders reconnect automatically, and Hide offline results refresh as folders connect or disconnect. Playback and file operations become available after access is granted.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/db29b8a0"><code>db29b8a0</code></a> — <strong>Redesign the library workspace and settings</strong></summary>
<p>Reworked the main library with catalogue navigation, clearer search and filters, consistent gallery controls, and light and dark themes. Settings now have searchable categories, while the video inspector, catalogue editor, import wizard, and dialogs follow the same interface conventions. Pinned controls remain available with their existing expand/collapse behavior.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/2034ec3e"><code>2034ec3e</code></a> — <strong>Refine compact layouts and catalogue workflows</strong></summary>
<p>Improved compact and narrow-window layouts, translated the new interface labels, made hierarchical tag branches collapsible, and limited Recently played to videos with playback history. Native catalogue creation, preview refresh, and dialog keyboard behavior received additional validation.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/b90a0428"><code>b90a0428</code></a> — <strong>Unify Details controls and video selection</strong></summary>
<p>Moved Word cloud, Similar, Recent, Details, and Tags controls into the gallery toolbar and placed preview-size controls beside the video count. Replaced the upper video preview with an optional Auto-open Details control, added selection highlighting and separate-click deselection in double-click mode, and retained double-click playback. The bottom Details panel now includes editable notes on the right; notes-only edits are marked for catalogue saving. Settings close buttons and narrow-window panels remain reachable.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/d49be2e12e34af7cf4847a3bddf78f0b1119b31e"><code>d49be2e1</code></a> — <strong>Hide Tags controls from the opening wizard</strong></summary>
<p>Kept the right-side Tags panel and its floating opener out of the opening wizard regardless of the saved panel state or platform startup timing. The saved panel preference remains intact for the catalogue interface, and regression coverage protects both the panel and opener from appearing over the wizard.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/16a9ef8beb7c7424410a968f3b68b09cf09644fa"><code>16a9ef8b</code></a> — <strong>Add a verified native Linux Debian build</strong></summary>
<p>Added a manual, read-only GitHub Actions workflow that builds the AMD64 Debian package natively on Ubuntu 22.04, compiles the reviewed FFmpeg and x264 sources for Linux, and runs the complete static and automated test suites. The pipeline verifies Debian metadata and installation, Electron and media-tool architecture and linkage, packaged runtime boundaries, desktop and file-association metadata, licensing notices, corresponding-source completeness, functional media extraction, and packaged startup under Xvfb before producing an expiring CI artifact.</p>
<p>The artifact contains the <code>.deb</code>, a platform-qualified matching media-source archive, and verified SHA-256 checksums. The workflow cannot publish a release, preventing an untested Linux build from being attached to an existing release automatically.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/e7a7a34ded8123696c828323df257aa53c264e65"><code>e7a7a34d</code></a> — <strong>Make packaged notices platform-aware</strong></summary>
<p>Made the legal-notice inventory follow the dependencies actually installed for the target platform. Linux now prunes the absent macOS-only DMG helper and its complete optional dependency closure without weakening checks for required runtime packages, while macOS retains its existing reviewed inventory. Platform packages must still contain an exact notice for every shipped Node and compiled-renderer dependency, including the fork’s audited copyright attributions.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/8230f78671876950ea344b0758ba8263e9f1847b"><code>8230f786</code></a> — <strong>Fix the Linux desktop video category</strong></summary>
<p>Moved the complete <code>AudioVideo;Video</code> classification into Electron Builder’s authoritative Linux category field. The generated desktop entry now retains both the main multimedia category and the more specific video category instead of silently replacing the custom entry during packaging.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v1.1.3">v1.1.3</a> — 3 September 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/0c61f06eca7f0b8f69aa08c4157d9c32d9565f19"><code>0c61f06e</code></a> — <strong>Fix restored legacy catalogue startup and shutdown</strong></summary>
<p>Restored startup when the saved current catalogue is a legacy <code>.vha2</code> file: the read-only-or-duplicate decision now appears above the startup cover, and cancelling the initial decision returns to the opening wizard. Closing from that decision or before any catalogue has opened now saves application settings without attempting a catalogue write, while a missing or stale renderer can no longer trap the app in its shutdown handshake. Active editable catalogues retain the existing save-before-close protections.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/cfd7098a75aae4153bb90a931afcda9119dcd221"><code>cfd7098a</code></a> — <strong>Update Angular and Electron maintenance releases</strong></summary>
<p>Applied the compatible maintenance releases across Angular, Angular Material, Angular ESLint, TypeScript ESLint, Electron, and Electron Builder, and aligned the declared Node.js support range with the complete build toolchain. The live npm audit now falls from 102 affected package nodes to eight moderate findings, all confined to the development-server and build-tool chain; the production-and-non-optional audit reports zero findings. No high or critical advisories remain, and no forced audit rewrite or framework-major migration was used.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/dd294616cd08e478ed559c0d9e54fd231cc48170"><code>dd294616</code></a> — <strong>Reduce dependency and packaged-runtime debt</strong></summary>
<p>Replaced the obsolete third-party Trash wrapper with Electron's native, literal-path Trash operation, removing its vulnerable UUID and globbing dependency chain from the shipped application. Removed the broad forced <code>glob</code> and <code>minimatch</code> downgrades, moved linting from the unsupported ESLint 8 line to ESLint 9 without changing the existing lint baseline, and regenerated the lockfile from an isolated dependency resolution. Runtime staging remains limited to the exact production closure, while third-party notice generation now follows the exact packaged Node, optional packaging, and compiled-renderer dependency sets.</p>
<p>The staged Node runtime contains none of the removed <code>trash</code>, <code>uuid</code>, <code>glob</code>, <code>globby</code>, <code>minimatch</code>, or <code>brace-expansion</code> packages.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v1.1.2">v1.1.2</a> — 1 September 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/b8f36e43af7649308ed8293e2103acd9f9441952"><code>b8f36e43</code></a> — <strong>Refactor thumbnail regeneration state and IPC</strong></summary>
<p>Moved folder thumbnail-regeneration bookkeeping and all individual and folder regeneration messaging out of the main Home component into typed, independently testable sessions, coordinators, and services. Incoming events are validated at runtime, listeners are disposed and fenced against stale callbacks, and progress is correlated to the exact request, catalogue, source, and expected video hashes. Same-path catalogue reloads retain a safe cancellation tombstone, malformed progress can cancel only the authenticated active batch, and stale or duplicate terminal events cannot mutate a newer catalogue session.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/b67cf67efffbfa1726dc2be160acf7325f6a74c7"><code>b67cf67e</code></a> — <strong>Refactor catalogue persistence and gallery state</strong></summary>
<p>Split catalogue opening, save and close messaging, catalogue-document projection, and gallery-layout policy out of the main Home component into typed coordinators and focused services. Catalogue requests remain serialised, late callbacks from disconnected listeners are ignored, save and close state transitions retain their established behaviour, and gallery measurement timing stays in the renderer while deterministic layout calculations can be tested independently. Focused lifecycle and parity coverage protects the user-visible workflows during further decomposition of central application state.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/ceaa3c21f5b0420635cdcedd16245eedee2b5a27"><code>ceaa3c21</code></a> — <strong>Harden Electron and media authority boundaries</strong></summary>
<p>Sandboxed and context-isolated the renderer behind a narrow allowlisted preload bridge, replaced unrestricted local-file access with constrained application and generated-media protocols, and moved catalogue, source-folder, media-location, and write authority into the main process. Catalogue transitions and generated-preview mutations are serialised; extraction inputs and output roots are validated against canonical filesystem identities; stale, redirected, or unauthorised renderer requests fail closed. Regression and packaged-application checks now cover the hardened Electron boundary, persistence authority, path handling, and preview publication lifecycle.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v1.1.1">v1.1.1</a> — 22 August 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/4f65fc2"><code>4f65fc2</code></a> — <strong>Fix compact gallery layout on startup</strong></summary>
<p>Compact View now restores its saved gallery geometry correctly at startup, including when the sidebar or Tags panel is open. The gallery renders restored layout classes before measuring, observes later gallery-width changes, and refreshes virtual-scroller measurements after panel transitions, so thumbnails fill the available space without toggling the view off and on.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/7638bd7"><code>7638bd7</code></a> — <strong>Add compact clean-name thumbnail controls</strong></summary>
<p>Compact View can now optionally show each video’s clean catalogue name inside the preview, with its metadata row immediately above. The option is available in View Settings and from a toolbar glyph beside Compact View; existing settings profiles reveal it automatically. The playlist control now sits at the top beside Favorites, leaving the thumbnail information unobscured.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v1.1.0">v1.1.0</a> — 21 August 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/a04c4d2"><code>a04c4d2</code></a> — <strong>Make catalogue save failures recoverable</strong></summary>
<p>Catalogue Editor now validates media file and folder edits before mutating saved locations, shows inline guidance for invalid paths, and preserves authoritative alternate-location data. Save failures identify the affected catalogue entry. If a catalogue still cannot be saved while closing, the native safety dialog now offers either to keep working or explicitly quit without saving the current catalogue changes, while leaving the existing catalogue file untouched. Regression coverage confirms that ordinary punctuation in custom-thumbnail file names, including ampersands, is accepted.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/e4e09c3"><code>e4e09c3</code></a> — <strong>Restore safe catalogue drag and drop</strong></summary>
<p>Restored opening <code>.scaena</code> and <code>.vha2</code> catalogues dropped onto the app. Dropped files now resolve through Electron’s supported path API and enter the same validated, serialised open workflow as other catalogue requests, preserving the legacy read-only or duplicate choice and keeping custom-thumbnail drops on gallery items isolated from catalogue opening.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/91baf5d"><code>91baf5d</code></a> — <strong>Remove the legacy demo mode</strong></summary>
<p>Removed the dormant demo build flag, the 50-video catalogue and scan limits, the demo labels and translations, and the obsolete standalone demo assets. Catalogues now always load and accept their complete set of videos. Regression, release-preflight, and packaged-application checks prevent the retired limits or stale compiled demo code from returning.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/100cba7"><code>100cba7</code></a> — <strong>Add safe Video Hub App catalogue interoperability</strong></summary>
<p>Opening a legacy <code>.vha2</code> catalogue now presents a structured choice to browse and play it read only, or create a unique adjacent <code>.scaena</code> duplicate and reopen that copy with full editing, scanning, and saving. Read-only sessions display a persistent badge and block catalogue, source-file, scan, watcher, preview, rename, and deletion changes while leaving the original catalogue and backup untouched; if the primary legacy file is invalid, a validated backup can be opened in memory or used to create the duplicate without rewriting the source files.</p>
<p>Current Hub can now export an editable <code>.scaena</code> catalogue as a Video Hub App-compatible <code>.vha2</code> copy after clearly disclosing conversion limits. Export preserves supported video metadata and promotes an available media location, while omitting fork-only Date Added, tag hierarchy, alternate-location, ignored-directory, availability/import-error, and pending-deletion state. Finder, startup, and file-picker open requests are queued and handled in order so multiple requests cannot overlap.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/f19ae57"><code>f19ae57</code></a> — <strong>Harden packaged dependency attribution and licensing</strong></summary>
<p>Added a deterministic, version-specific notice inventory for every dependency present in the packaged application or compiled renderer, with audited historical notices for packages whose published archives omit complete attribution. Packaged builds now expose renderer, Electron, Chromium, and runtime notices in a readable legal directory, while release verification fails if packaged dependencies and tracked notices differ. FFmpeg and x264 distribution guidance now reflects the published binary workflow and its matching corresponding-source requirement.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/0c39dbe"><code>0c39dbe</code></a> — <strong>Remove the unused local server</strong></summary>
<p>Removed the unused local web server and remote-control feature, including its Current Hub controls, IPC and saved settings, bundled resources, translations, and server-only runtime dependencies. Packaging checks now prevent retired server files or dependencies from re-entering builds, reducing unused code and maintenance surface without changing local catalogue workflows.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v1.0.0">v1.0.0</a> — 16 August 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/cf87ade"><code>cf87ade</code></a> — <strong>Align the opening wizard with Settings</strong></summary>
<p>Restyled the opening wizard with the same numbered review-ledger structure, typography, borders, spacing, and controls as Settings. Opening an existing catalogue and creating a new one now have clearer visual grouping while retaining the existing workflow, saved-theme behaviour, and responsive layout.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/ec5f0da"><code>ec5f0da</code></a> — <strong>Selectively incorporate applicable upstream fixes</strong></summary>
<p>Removed the obsolete override of Electron's built-in <code>file:</code> protocol while retaining normal catalogue, media, and preview loading. The Details tray thumbnail now exposes the existing video context menu, and synthetic Folder View entries carry Last Played and Times Played values from their contained videos so those sorting modes also work at folder level. Folder rows now use a distinct namespaced identity to avoid colliding with the first video they contain, with regression coverage for each adapted change.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/c7be038"><code>c7be038</code></a> — <strong>Restore and streamline Main Settings zoom controls</strong></summary>
<p>Restored the missing decrease and increase controls in Main Settings as compact, theme-aware circular buttons with visible symbols, hover and keyboard-focus feedback, and accessible labels. Removed the repeated zoom and language labels from their content rows, then left-aligned the zoom controls and a proportionately sized language selector beneath their existing section headings.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/765bd3f"><code>765bd3f</code></a> — <strong>Improve Current Hub folder management and extraction safety</strong></summary>
<p>Restyled every settings tab as a structured review ledger and reorganised Current Hub around clearer catalogue, video-location, server, and summary sections. Configured roots now expose expandable subdirectory trees with independent rescanning and thumbnail regeneration, optional empty-folder hiding, persistent per-subdirectory ignore controls, and separate choices for scanning and preview generation when adding or rescanning folders. Ignoring a subtree excludes it from future scans and removes only its catalogue associations; entries reachable through another configured location retain their metadata, while metadata-bearing removals receive a structured confirmation.</p>
<p>Overlapping parent and child source folders now resolve to one logical catalogue entry with multiple durable locations, preserving tags, notes, ratings, play history, Date Added, and availability when either source is removed or temporarily offline. Rescan snapshots, watcher restoration, playback paths, folder statistics, and thumbnail planning understand those alternate locations. Extraction was also hardened for broad and network-hosted folders with bounded directory traversal, deduplicated work, controlled decoder concurrency, cancellable media processes, sequentially assembled filmstrips, scan safety limits, and batched interface refreshes. These changes prevent the previous memory and allocation spikes while retaining practical throughput on capped network storage.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-tem.3">v3.3.0-tem.3</a> — 7 August 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/371e976"><code>371e976</code></a> — <strong>Add persistent hierarchical tagging</strong></summary>
<p>Manual tags can now be organised into persistent nested hierarchies in the Tags tray. Tags and branches can be created independently of videos, moved or separated with drag and drop, coloured individually, filtered as exact tags or complete branches, and removed catalogue-wide with affected-video safeguards. Unassigned tag definitions survive saving and reopening, while Catalogue Editor metadata import and search preserve canonical hierarchy paths. Batch assignment supports nested tags, and Video Details presents compact individual tag levels whose removal is restricted to the selected hierarchy branch and its descendants, including when unrelated branches use the same visible name.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/fa9e7a4"><code>fa9e7a4</code></a> — <strong>Move hierarchical tags into a right-side source panel</strong></summary>
<p>Replaced the bottom Tags tray with a compact right-side source panel that keeps nested tags visible alongside the gallery. The panel provides filtering, independent tag creation, hierarchy expansion, frequency display, sorting, batch assignment, drag-and-drop organisation, and catalogue-wide removal controls. Gallery and breadcrumb sizing now adapt to the panel, while a floating Tags control opens it without displacing the other tray tabs.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/fa9e7a4"><code>fa9e7a4</code></a> — <strong>Clarify application confirmation dialogs</strong></summary>
<p>Reworked renderer confirmation dialogs into a consistent progressive-disclosure layout with concise summaries, before-and-after transitions, supporting safety guidance, expandable impact details, and action-specific warning or destructive styling. Metadata changes, thumbnail regeneration, file deletion, and hierarchy operations now present their scope more clearly before execution.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-tem.2">v3.3.0-tem.2</a> — 4 August 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/4053cbc"><code>4053cbc</code></a> — <strong>Add safe Catalogue Editor metadata transfer</strong></summary>
<p>Added human-readable metadata export and category-selectable import matched solely by globally unique file hashes. Imports are limited to the Catalogue Editor results displayed when import begins, enter a read-only preview showing only affected entries, highlight every proposed field change, require confirmation, and revalidate before mutation. Save notices now follow the actual catalogue save result. The search selector also covers every editable field, visible file detail, and entry state using human-readable values.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/d3a5f73"><code>d3a5f73</code></a> — <strong>Put Catalogue Editor match controls first</strong></summary>
<p>Reordered each Catalogue Editor search line so its Contains or Does Not Contain condition appears before the search text and field selector. The visual order and keyboard tab order now follow the same condition–query–field sequence, with responsive layouts preserving that relationship on narrower windows. Regression coverage guards the intended control order.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/8755aea"><code>8755aea</code></a> — <strong>Stabilise scrolling across gallery detail views</strong></summary>
<p>Full View now uses deterministic row geometry and a small rendering buffer, while gallery measurements are refreshed in a coordinated order after view, size, zoom, ribbon, sidebar, and tray changes. Details View and Details View 2 no longer focus every newly recycled Add tag field, which previously made Chromium race through the catalogue as virtual rows were created. Measurement-distorting height transitions and the decorative virtual-scroller spacer were also removed, with regression coverage added for layout calculations and focus behaviour.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/3d5b67c"><code>3d5b67c</code></a> — <strong>Make rescans recoverable and restore settings feedback</strong></summary>
<p>Repeated folder scans now use isolated per-source snapshots, ignore stale or failed results, and retain temporarily unavailable videos so tags, notes, ratings, play history, Date Added, and other user metadata survive network or external-drive interruptions. Recovered or renamed files replace their previous entry instead of accumulating obsolete records. Unavailable entries stay out of the normal gallery and thumbnail work and can be filtered explicitly in the Catalogue Editor. Settings option icons also retain visible selected states and balanced spacing, while inactive tabs use opaque theme-aware hover feedback.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/a18e18d"><code>a18e18d</code></a> — <strong>Replace branding with theme-aware Blue T icons</strong></summary>
<p>Replaced the previous green roundel throughout the interface, startup screen, file association, Dock integration, and generated macOS, Windows, and Linux icon sets with the supplied Blue T artwork. Dark mode and the dark static application icon are the defaults, while the running macOS Dock icon follows the saved in-app theme. Packaged assets are checked against the reviewed light and dark masters.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/d341e1c"><code>d341e1c</code></a> — <strong>Modernise the interface and Catalogue Editor search</strong></summary>
<p>Applied the Frosted Graphite design across the title bar, toolbar, sidebar, gallery, trays, settings, wizard, Catalogue Editor, video details, dialogs, and context menus. Typography, spacing, semantic colours, controls, focus states, and light and dark mode treatment are now more consistent while preserving existing workflows. Catalogue Editor search rows also gained case-insensitive Contains and Does Not Contain operators that combine cumulatively and handle missing fields correctly.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-tem.1">v3.3.0-tem.1</a> — 1 August 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/2f091e6"><code>2f091e6</code></a> — <strong>Rebrand the application as Theatrum Ex Machina</strong></summary>
<p>Renamed the application and replaced inherited package names, platform identifiers, visible links, settings identity, icons, and logos while retaining upstream attribution and licensing. New hubs use the <code>.scaena</code> extension with Finder and wizard support, while legacy <code>.vha2</code> and JSON catalogues remain compatible. The opening wizard follows the saved theme, packaged applications include their complete runtime dependencies, and thumbnail regeneration gained visible progress, cancellation, and shutdown safeguards.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/f472075"><code>f472075</code></a> — <strong>Add persistent Date Added metadata and editing</strong></summary>
<p>Newly discovered videos now receive an absolute Date Added timestamp that is retained through retry, rescan, rename, and move recovery. Legacy entries remain unknown rather than receiving invented dates. The main interface can sort by Date Added, folder rows aggregate the latest known descendant date, and the Catalogue Editor supports validated per-entry and confirmed bulk editing.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/b5a62bf"><code>b5a62bf</code></a> — <strong>Add safe folder thumbnail regeneration and catalogue editing</strong></summary>
<p>Current Hub folders gained confirmed, cancellable thumbnail regeneration with sequential processing, validated staging, rollback, and crash recovery. Unsafe thumbnail settings are normalised, filmstrip scrubbing is stabilised, and conflicting save, close, custom-thumbnail, and editor actions are blocked during regeneration. The Catalogue Editor also gained cumulative search rows, title-case fields, simplified numeric controls, and confirmed bulk replacement for safe metadata fields.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/2caed2a"><code>2caed2a</code></a> — <strong>Show ribbon descriptions beside toolbar icons</strong></summary>
<p>Replaced native ribbon tooltips with a translated inline description that follows pointer hover and keyboard focus. The reserved label area does not shift surrounding controls, and accessible names and visible keyboard-focus indicators remain available.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/44958e5"><code>44958e5</code></a> — <strong>Correct thumbnail regeneration counts</strong></summary>
<p>Regenerated previews now use the current hub extraction settings instead of stale per-video metadata. Completion belongs to the exact queued job, successful counts are synchronised across matching catalogue entries, invalid default screenshots are cleared, and failed or cancelled work leaves catalogue metadata unchanged.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.8">v3.3.0-sin.8</a> — 24 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/0e48891"><code>0e48891</code></a> — <strong>Improve Catalogue Editor entry contrast</strong></summary>
<p>Added alternating row backgrounds, stronger borders, and a clearer action divider so dense Catalogue Editor results are easier to distinguish. Hovered, focused, deleted, light-mode, and dark-mode rows receive distinct visual states, reducing the chance of editing the wrong entry.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/55af515"><code>55af515</code></a> — <strong>Add thumbnail regeneration and hash copying</strong></summary>
<p>Added a context-menu command that recreates the selected video's thumbnail, filmstrip, and enabled preview clip through the existing extraction queue and reports completion or failure. The Catalogue Editor also gained an accessible control for copying a file hash.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/6008b94"><code>6008b94</code></a> — <strong>Refine the Current Hub folder list</strong></summary>
<p>Reduced excess spacing between source folders and styled the final folder name separately, making hubs with several locations more compact while keeping the actual destination easier to identify in dark mode.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/4b0cb25"><code>4b0cb25</code></a> — <strong>Handle media import failures gracefully</strong></summary>
<p>Imports now tolerate damaged, incomplete, slow, or temporarily unavailable media, particularly on mounted and network storage. Probing receives longer timeouts and one settling retry; persistent failures create a thumbnail-free entry tagged <code>import_error</code> and continue importing the remaining files instead of stopping the entire operation. Failure placeholders remain usable across the supported views.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.7">v3.3.0-sin.7</a> — 22 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/822e274"><code>822e274</code></a> — <strong>Harden local operations and media-tool packaging</strong></summary>
<p>Privileged requests are accepted only from the active application window, while paths, links, renames, deletions, and custom-player launches are validated without assembling shell commands. Shutdown waits for catalogue and settings saves. The application uses locally built FFmpeg and FFprobe binaries with matching source, licence notices, architecture and linkage checks, and extraction verification included with the package.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.6">v3.3.0-sin.6</a> — 21 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/dfbf7d0"><code>dfbf7d0</code></a> — <strong>Harden catalogue saves and recovery</strong></summary>
<p>Catalogue and settings writes are validated, atomic, and serialised. New data is written to a temporary file, forced to disk, read back, and then moved into place while the previous valid catalogue remains available as a backup. Opening malformed, empty, unreadable, missing, or disconnected catalogues now produces controlled recovery options instead of crashing, and save failures prevent unsafe hub switching, editor closure, or shutdown.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.5">v3.3.0-sin.5</a> — 20 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/0a5e92c"><code>0a5e92c</code></a> — <strong>Add Catalogue Editor tag workflows</strong></summary>
<p>Added normalised comma-separated tag editing, case-insensitive duplicate prevention, autocomplete, support for new custom tags, and batch tagging of the currently displayed results. Closing the editor refreshes the main gallery, Details tray, and scrolling results immediately.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/e4fa163"><code>e4fa163</code></a> — <strong>Improve global tag removal controls</strong></summary>
<p>Manual tags in the Tags tray can now be removed catalogue-wide after a confirmation dialog identifies the tag and affected-video count. Confirming removes the tag from every video, clears its count and colour metadata, marks the catalogue for saving, and refreshes the open details view.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/1417549"><code>1417549</code></a> — <strong>Improve dark-mode details and sidebar contrast</strong></summary>
<p>Moved Video Details notes into a dedicated right-side area so they no longer overlap the path and restyled local zoom controls for consistency. Search-sidebar filter chips now choose black or white foreground text from their background colour, keeping video-name, tag, folder-name, and fuzzy-search values readable in dark mode.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.4">v3.3.0-sin.4</a> — 19 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/217b6d9"><code>217b6d9</code></a> — <strong>Apply a fork-specific application identity</strong></summary>
<p>Renamed the application, package metadata, visible interface, file association, repository links, and platform identifiers to distinguish the fork from upstream. Added native Debian package metadata, included the upstream MIT licence in installed applications, and displayed clear fork support and attribution information.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/96e52a8"><code>96e52a8</code></a> — <strong>Use the Linux icon set for Debian packaging</strong></summary>
<p>Changed Linux packaging to use the project's PNG icon set rather than the macOS <code>.icns</code> file, supplying Debian with the expected formats and sizes for a correctly presented installed application.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.3">v3.3.0-sin.3</a> — 19 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/22eba40"><code>22eba40</code></a> — <strong>Standardise fork settings and interface wording</strong></summary>
<p>Removed the incompatible upstream update checker and replaced it with clear fork and supported-upstream links. Settings wording, title case, Current Hub grouping, zoom controls, labels, and several copy errors were corrected for a more consistent interface.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/742ea72"><code>742ea72</code></a> — <strong>Improve high-resolution and dark-mode presentation</strong></summary>
<p>Raised the top toolbar to 40 pixels and enlarged its controls and icons, with related offsets adjusted to retain alignment. Dark-mode backgrounds, borders, text, forms, tabs, the Tags tray, sidebar, statistics, and active states gained stronger contrast for improved readability and targeting on high-resolution displays.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.2">v3.3.0-sin.2</a> — 18 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/6deb525"><code>6deb525</code></a> — <strong>Exclude development files from application packages</strong></summary>
<p>Replaced the broad Electron package pattern with an explicit runtime allowlist containing compiled application output, main-process JavaScript, shared interfaces, and translations. Development source, caches, and unrelated project files are no longer shipped, reducing package size and making installed contents more predictable.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/324fb48"><code>324fb48</code></a> — <strong>Confirm file deletion from the context menu</strong></summary>
<p>Added a confirmation dialog before moving a selected video to the trash or deleting it permanently. The prompt names the file, and permanent deletion receives a stronger irreversible-action warning before the main process receives the request.</p>
</details>

</details>

<details>
<summary><strong><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/tag/v3.3.0-sin.1">v3.3.0-sin.1</a> — 18 July 2026</strong></summary>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/8c50f99"><code>8c50f99</code></a> — <strong>Extend extraction timeouts and reset play counts</strong></summary>
<p>Increased thumbnail and filmstrip extraction time allowances to reduce failures with high-resolution, slow, or network-hosted media. Added a Reset Times Played action that clears every video's play count, resets the related filter, marks changed catalogues for saving, and treats missing legacy values as zero.</p>
</details>

<details>
<summary><a href="https://github.com/sebiimaks/Theatrum-Ex-Machina/commit/68f2b47"><code>68f2b47</code></a> — <strong>Add the Catalogue Editor</strong></summary>
<p>Added an in-app editor for searching and correcting catalogue metadata including names, paths, tags, ratings, year, play count, default screenshot, and notes. Entries can be marked deleted or restored, active and deleted counts remain visible, and edits can be saved to the open catalogue without restarting the application.</p>
</details>

</details>

# Theatrum Ex Machina

Browse your video collection by thumbnail, filmstrip or clip. Search filenames and tags, rate videos, add notes and open a selection in your preferred player. Your original videos stay in their folders. Each *hub* keeps a catalogue and a separate set of previews so you can browse even when the video drive is offline.

[Download the latest release](https://github.com/sebiimaks/Theatrum-Ex-Machina/releases/latest) · [What’s new in 2.1.0](./CHANGELOG.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [Privacy](#control-system-history-and-thumbnails) · [Report an issue](https://github.com/sebiimaks/Theatrum-Ex-Machina/issues)

![Gallery with a selected video, its notes and rating below, and the tag hierarchy on the right](./screens/20261216_main_hub.png)

## Install or update

This guide covers **2.1.0**. Check the [releases page](https://github.com/sebiimaks/Theatrum-Ex-Machina/releases) for the latest published version. Updates are manual. Before upgrading, quit the app and back up your `.scaena` files and their preview folders.

| Platform | Requirements and downloads |
| --- | --- |
| macOS | Version 2.1.0 requires an Apple Silicon Mac (ARM64) running macOS 13 Ventura or later. Choose the application ZIP ending in `-arm64.zip`. |
| Linux | The AMD64 Debian package is a [test build](./BUILDING.md#debianubuntu-amd64-test-packages). The installation checks cover Ubuntu 22.04 and Debian 12 and 13. |

On a Mac, extract the ZIP and move **Theatrum Ex Machina.app** to Applications or another folder of your choice. The app is unsigned and unnotarized. macOS may ask for approval the first time you open it.

To verify a download, compare its SHA-256 digest with the entry for that filename in the accompanying checksum file. On macOS, run `shasum -a 256` followed by the path to the ZIP. On Linux, use `sha256sum`. The media-source and GitHub source archives are for building or redistributing the software. You only need the application package to run it.

## Open or create a hub

New catalogues use the `.scaena` extension.

- To open an existing hub, choose **Open catalogue** or select an entry under **Recent catalogues**. You can also drop a `.scaena` file onto the app.
- To create a hub, enter a catalogue name, select the folder containing your videos, and choose where to save the catalogue and previews. Adjust **Preview options** if needed, then select **Create catalogue**.
- To add or manage source folders later, open **Settings → Library & sources**. This is also where you can rescan folders and regenerate their previews.

On Linux, you can select several `.scaena` files in your file manager and choose **Open With → Theatrum Ex Machina**. The app opens them one at a time in the order the file manager supplies. If all selected files open successfully, the last hub stays on screen. If a catalogue cannot be read, the app displays an error and opens the catalogue chooser.

Keep the catalogue and its preview folder together when moving a hub. Connect the original video drive for playback and file operations.

## Browse and organise videos

Use the left sidebar to switch between **All videos**, **Folders**, **Favourites**, **Playlist**, and **Recently played**. Recently played contains only videos with playback history. Search from the top bar and use **Filters** to narrow the results.

Choose a gallery layout from **View** and change preview size with the **−** and **+** controls beside the video count. **Compact view** reduces spacing in thumbnail and clip layouts.

To cycle through a video’s screenshots while the pointer stays still, turn on **Settings → Gallery & previews → Cycle on hover**. Turn on **Reset thumbnail on leave** to return to the cover or your chosen default frame when you move away.

Open **Settings → Tags & notes → Show auto-generated tags** to browse words and phrases from video filenames. Select a suggestion to search the current hub.

The gallery toolbar provides **Word cloud**, **Similar**, **Recent**, **Details**, and **Tags**. Similar, Recent, and Details open along the bottom of the gallery. Tags opens the right-side panel, where you can expand and collapse tag branches, filter videos, and organise tags into hierarchies.

Select a video to work with its tags, rating, and notes in **Details**. Enable **Auto-open Details** to open that panel whenever you select a video. In double-click mode, one click highlights a video, a later separate click deselects it, and a double-click opens it for playback. Deselecting also closes Details when Auto-open Details is enabled. These controls work in both regular and compact layouts.

Right-click a video for actions such as **Rename file**, **Open folder**, and **Regenerate thumbnails**. Actions that need the original video are unavailable while its source is disconnected or access has not been granted.

## Keyboard shortcuts

Press **Tab** to focus a gallery preview. Use **Tab** and **Shift+Tab** to reach the other controls on a card.

| Key | Action in the gallery |
| --- | --- |
| Arrow keys | Move between previews. |
| Home / End | Jump to the first or last result. |
| Space | Select or deselect the focused video. |
| Enter | Play the focused video. |

On a folder, **Space** or **Enter** opens it. In batch tagging mode, either key toggles selection.

In the gallery, hold **Command** on macOS or **Ctrl** on Linux and press one of these default keys. Move focus out of any text field first.

| Key | Action |
| --- | --- |
| 1–7 | Switch between the seven gallery views. |
| 0 | Clear all filters. |
| Y | Open or close the Tags panel. |
| L | Toggle compact view. |
| O | Open Settings. Press **Esc** to close it. |

To change a shortcut, open **Settings → Keyboard shortcuts**, select its key and press a letter or digit. Choosing a key already in use reassigns it. Press the current key to remove the assignment or **Esc** to cancel. **Q** and **W** are reserved for quitting.

## Settings and playback history

Open **Settings** to search preferences or browse categories. Use the eye controls to choose which buttons appear in the toolbar. **Pinned** shows or hides that toolbar.

In **Settings → Maintenance**, use **Reset** beside the last played date to empty **Recently played** for the current hub. The play counts stay intact. Use the separate times played reset to clear counts. To change the date for one video, edit **Last Played** in **Catalogue editor**. Enter local time or leave the field blank for **Never played**.

### Recover settings on macOS

On macOS, application settings and the ordinary browser profile are stored in `~/Library/Application Support/Theatrum Ex Machina`. Settings are shared across hubs. If this folder has no `settings.json`, the app recovers the newest valid settings file from the known older Theatrum Ex Machina and Video Hub App support folders. Existing settings in the new folder take priority, and the older folders are left intact. Catalogue files and video previews stay in their existing locations.

During settings recovery, existing folder and player permissions from the previous `theatrum-ex-machina` support folder are preserved if no permission store exists in the new folder. Preferences from older Video Hub App versions do not grant file access. Select your hub again if it does not reopen automatically. Windows portable builds continue to keep settings beside the portable app.

Keep the older support folders while using older app versions or until you have confirmed that your recovered settings persist after quitting and reopening the updated app. Once you no longer need those versions, quit the app and archive or move the old support folders to Trash before permanently deleting them. Keep the current `Theatrum Ex Machina` folder.

## Control system history and thumbnails

On macOS and Windows, open **Settings → Maintenance → Privacy**. Both switches start off and apply across hubs. Linux builds omit these controls.

![Privacy settings with system recent documents and system thumbnail fallback both switched off](./screens/20261216_privacy.png)

- **Add opened catalogues to the system’s recent documents** lets the app send catalogue paths to the operating system when you open a hub. The app keeps its own **Recent catalogues** list either way. To clear that list and ask the system to clear the app’s recent documents, select **Clear the recently-opened history** in Maintenance. This leaves video play counts and dates intact.
- **Allow system thumbnails when FFmpeg fails** lets the app ask the operating system for a preview if FFmpeg cannot produce one. The system receives the video path and may cache the image. Leave this off to use FFmpeg alone. Some videos may then have a blank preview.

Changes are saved immediately in `system-privacy.json` alongside your settings. If a switch turns off for this session only, select **Retry save** before quitting. Resetting interface preferences leaves these choices unchanged.

Turning off either switch leaves existing history and cached images in place. Ordinary catalogues and previews remain unencrypted. External players may keep their own history.

## Reconnect a video source

Connect the external drive or network folder containing your videos. Leave the hub open and bring the app to the foreground to check for returning folders. It also checks periodically while the window is visible.

You can browse the saved catalogue while the app retries slow folders. A folder may briefly appear offline. You can switch hubs without waiting for the previous hub’s connection checks to finish.

If you haven’t already allowed or declined access for this hub and folder, the app asks **Allow Catalogue Folder Access?** Choose **Allow These Folders** only if you trust the hub and recognise every listed path. Choose **Open Without These Folders** to browse the saved catalogue without granting access. The app remembers this choice.

Previously approved folders reconnect automatically. **Hide offline** results refresh when a source connects or disconnects. Automatic folder watching has its own permission and is restored only when previously approved.

If a source still appears offline, check that it is mounted at the saved location and is readable by your account. The app's folder approval does not replace operating-system or network access permissions.

If you previously declined access or moved a folder, open the editable hub and go to **Settings → Library & sources**. Select **Not Connected** beside the source and choose its root folder to grant access. For a moved source, choose the folder with the same relative subfolders. Reconnecting keeps your videos, notes, tags and previews. Automatic watching stays off until you enable it.

To look for new or missing videos, select **Rescan** separately. The scan displays progress and offers **Cancel scan**. If the network becomes unavailable, the scan reports an error without treating a partial result as a complete catalogue update.

## Back up or recover a catalogue

Back up the `.scaena` file and its matching preview folder together. For example, keep `Tides.scaena` with `vha-Tides`. Make a separate backup of the original videos. The **256 MiB** limit applies to the catalogue file itself. If a save exceeds the limit, the existing catalogue and backup stay intact.

When you save changes, the app keeps the previous valid catalogue beside the current file. For example, the backup of `Tides.scaena` is `Tides.scaena.bak`. If the catalogue is damaged and a valid backup is available, check the catalogue path in **Recover catalogue** before choosing **Recover backup**. The backup may lack recent changes. The app shows where it preserved any recoverable damaged contents.

If either file changes while the prompt is open, reopen the catalogue to review the current files. On a shared drive, finish saving on one computer before editing the same catalogue on another.

## Use Video Hub App catalogues

Open a legacy `.vha2` catalogue to choose between browsing it **read only** and creating an editable `.scaena` duplicate. The original catalogue remains unchanged.

You can also export an editable `.scaena` catalogue as a Video Hub App-compatible `.vha2` copy from the library settings. Review the conversion notice before exporting. The copy omits Date Added, tag hierarchy and alternate media locations.

## Help and source code

Report problems or request features in [this fork's issue tracker](https://github.com/sebiimaks/Theatrum-Ex-Machina/issues). Include your app version, operating system, and the steps needed to reproduce the problem.

For development and local packages, see [Building from source](./BUILDING.md). For the original supported Video Hub App, visit [videohubapp.com](https://www.videohubapp.com/) or [whyboris/Video-Hub-App](https://github.com/whyboris/Video-Hub-App).

## Licensing and attribution

Theatrum Ex Machina is an independent personal fork of Video Hub App, copyright © 2022 Boris Yakubchik. The fork is developed with LLM assistance. The original developer does not support or endorse it. The application and fork modifications are distributed under the [MIT License](./LICENSE). Please support the original developer, [whyboris](https://github.com/whyboris).

Third-party software retains its own copyright and licence terms. Required notices are included in [Third-party notices](./legal/THIRD_PARTY_NOTICES.txt) and in each packaged application, alongside Electron's licence and Chromium's third-party credits.

Packaged `ffmpeg` and `ffprobe` executables include FFmpeg and x264 components under GPL-2.0-or-later. See the [FFmpeg and x264 notice](./legal/MEDIA-TOOLS.md) for licensing, corresponding-source, and redistribution information. Matching media source is supplied alongside each binary release.

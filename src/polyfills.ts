/**
 * This file includes polyfills needed by Angular and is loaded before the app.
 * You can add your own extra polyfills to this file.
 *
 * This file is divided into 2 sections:
 *   1. Browser polyfills. These are applied before loading ZoneJS and are sorted by browsers.
 *   2. Application imports. Files imported after ZoneJS that should be loaded before your main
 *      file.
 *
 * The current setup is for so-called "evergreen" browsers; the last versions of browsers that
 * automatically update themselves. This includes Safari >= 10, Chrome >= 55 (including Opera),
 * Edge >= 13 on the desktop, and iOS 10 and Chrome on mobile.
 *
 * Learn more in https://angular.io/docs/ts/latest/guide/browser-support.html
 */

/***************************************************************************************************
 * BROWSER POLYFILLS
 */

/** Evergreen browsers require these. **/
// import 'core-js/es6/reflect';
// import 'core-js/es7/reflect';

/**
 * The browser build uses the small `path` compatibility package for display
 * and catalogue-path calculations. Its implementation reads only
 * `process.platform` during module initialization. Electron no longer exposes
 * Node's process object to the renderer, so provide a frozen, data-only shim
 * before the application bundle loads. It deliberately has no environment,
 * filesystem, or process-control capabilities.
 */
const rendererGlobal = globalThis as unknown as {
  process?: unknown;
  theatrum?: { platform?: string };
};
if (rendererGlobal.process === undefined) {
  Object.defineProperty(globalThis, 'process', {
    configurable: false,
    enumerable: false,
    value: Object.freeze({ platform: rendererGlobal.theatrum?.platform || '' }),
    writable: false,
  });
}


/***************************************************************************************************
 * Keep Angular change detection connected to timers and Electron callbacks.
 */
import 'zone.js';


/***************************************************************************************************
 * APPLICATION IMPORTS
 */

/**
 * Date, currency, decimal and percent pipes.
 * Needed for: All but Chrome, Firefox, Edge, IE11 and Safari 10
 */
// import 'intl';  // Run `npm install --save intl`.

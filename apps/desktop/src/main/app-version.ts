declare const __PRESSAY_VERSION__: string;

/**
 * Product version, the build period is injected from package.json using vite define.
 * Do not use `app.getVersion()` as the product version: When started directly from the script without loading product metadata, it will return the version number of Electron itself.
 * (39.8.10 tray is displayed due to version 0.4.2.)
 */
export const APP_VERSION = __PRESSAY_VERSION__;

/**
 * The app version surfaced in the Settings page header and on GET /api/meta, so a deployment can be identified from either the UI or a curl.
 * Imported from package.json at build time (resolveJsonModule) - the bundler inlines the value into both the client bundle and the standalone server,
 * so the tag always matches the built artifact. Bump package.json to move it.
**/

import { version } from "../../package.json";

export const APP_VERSION: string = version;

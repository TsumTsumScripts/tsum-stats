// Set by vite.config.js (define): the commit the site was built from; date is "YYYY-MM-DD HH:MM" UTC.
declare const __SITE_BUILD__: {date: string; commit: string; changed: boolean};
/** False in the global build (vite.config.js): what is behind it exists only in the local site and snapshots. */
declare const __LOCAL_ONLY__: boolean;
// The Companion viewer's themes, fixed at build time (vite.config.js); null in other builds.
declare const __BUILT_THEMES__: {file: string; name: string}[] | null;

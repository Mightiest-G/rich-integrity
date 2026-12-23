/** Public Cloudflare R2 origin. Keys match the old site paths (`models/…`, `audio/…`). */
export const ASSET_BASE = "https://pub-f6609787affe4c598971d5246cd95af5.r2.dev";

/** Prefix a root-relative asset path. Query strings (cache bumps) stay on the URL. */
export function assetUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${ASSET_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

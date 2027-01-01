/** Round 24 version tag surface: Rich had no player-visible build
 * marker (only a hashed SW cache name), so "is the fix live?"
 * could not be answered from the title screen or the live bundle
 * by name. Title + Halted show it; scripts/live-tag-check.mjs
 * walks the live chunks and asserts this exact tag is baked in. */
export const BUILD_TAG = "round24";

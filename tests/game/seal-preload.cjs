"use strict";
// Stands in for the desktop app's server-entry.cjs in sealed-keys.test.mjs: leaves the sealing keys where
// src/lib/mcity/seal.ts looks, at once or a while after the start, as on a new install.
const give = () => {
  /** @type {any} */ (globalThis).__mcityLiteSealKeys = (process.env.LITE_TEST_SEAL ?? "").split(",").filter(Boolean).map((k) => Buffer.from(k, "base64"));
};
const after = Number(process.env.LITE_TEST_SEAL_AFTER_MS ?? 0);
if (after) setTimeout(give, after).unref();
else give();

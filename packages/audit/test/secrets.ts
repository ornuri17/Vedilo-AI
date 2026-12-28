// The made-up secrets the scrub canaries plant: in a page (write.browser.test.ts) and in the
// pull-request text (pr-text.test.ts, github.test.ts). One list, so every sink is held to the same ones.

export const PASSWORD = "Hunter2-Secret-Pass";
export const URL_TOKEN = "abcSecretTok99";
// Built at run time: 40 letters and digits, the shape capture masks as opaque.
export const LONG_TOKEN = "f7".repeat(20);
export const EMAIL = "jordan.doe@example.org";
export const TYPED_EMAIL = "sam.lee@example.net";
export const CODE = "482913";
export const TYPED_CODE = "731842";
export const SECRETS = [PASSWORD, URL_TOKEN, LONG_TOKEN, EMAIL, TYPED_EMAIL, CODE, TYPED_CODE];

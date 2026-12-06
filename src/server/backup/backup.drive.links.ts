// Prefilled Google links of the Drive card (PLAN/10 §3.3, Rule 15). `?project=` is left out until lab L3 shows the
// console accepts a project number there; after a failed call the exact link from Google's error is used instead.

/** Turns on the Google Drive API in the picked Cloud project (link from Google's Drive quickstart). */
export const DRIVE_ENABLE_API_URL = "https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com";
/** Google Auth Platform → Audience, where "Publish app" is. */
export const GOOGLE_AUDIENCE_URL = "https://console.cloud.google.com/auth/audience";
/** The user's Google storage page (quota_low action). */
export const GOOGLE_STORAGE_URL = "https://one.google.com/storage";

/**
 * The page the browser opens after Aftersee is removed.
 *
 * `runtime.setUninstallURL` makes the browser open this address in a new tab
 * once the extension is uninstalled (Chrome 99+, Firefox 47+). The address is
 * fixed: no identifier, version, locale or usage data is appended, so the
 * extension itself transmits nothing. The page is a third-party form; what a
 * visitor types there goes to that service and is outside this extension's
 * control. See PRIVACY.md.
 *
 * Set to an empty string to turn the survey off.
 */
export const UNINSTALL_SURVEY_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSdaKu6Y0S-wOjrViZ24kdbpmUP5dDTeRjmrHLiHsTBnaoKl6g/viewform";

/** Chrome and Firefox both reject an uninstall URL longer than this. */
const MAX_UNINSTALL_URL_LENGTH = 1023;

/**
 * The URL to register, or null when the survey is off or the constant is not
 * usable. Only https is accepted: the survey must not be served over a
 * connection that can be read or rewritten on the way.
 */
export function uninstallSurveyUrl(configured: string = UNINSTALL_SURVEY_URL): string | null {
  const url = configured.trim();
  if (!url || url.length > MAX_UNINSTALL_URL_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.protocol === "https:" ? url : null;
}

/**
 * Register the survey for the browser to open after removal.
 *
 * `setUrl` is `browser.runtime.setUninstallURL`. Resolves to whether a URL was
 * registered and never rejects, so a failing survey cannot break an install.
 */
export async function registerUninstallSurvey(
  setUrl: (url: string) => Promise<unknown>,
  configured?: string,
): Promise<boolean> {
  const url = uninstallSurveyUrl(configured);
  if (!url) return false;
  try {
    await setUrl(url);
    return true;
  } catch (error) {
    console.warn("[aftersee] could not set the uninstall survey URL", error);
    return false;
  }
}

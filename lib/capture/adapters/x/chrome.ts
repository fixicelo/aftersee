/**
 * Locale-independent detectors for X's own chrome.
 *
 * X localises the labels on its action bars, translation controls, verified
 * badges and unavailable-post placeholder. They come from the shared
 * vocabulary so an English-only or Chinese-only regex never decides that a
 * Spanish/French/Japanese… chrome line is part of someone's post.
 */
import {
  ACTION_LABELS,
  AD_LABELS,
  AUTH_CHROME_LABELS,
  LESS_LABELS,
  MORE_LABELS,
  TRANSLATION_LABELS,
  TRANSLATION_PREFIXES,
  escapeRegExp,
} from "../../../ui-vocab";

function alternatives(labels: readonly string[]): string {
  return Array.from(new Set(labels))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
}

const NOISE_WORDS = Array.from(
  new Set([
    ...ACTION_LABELS,
    ...MORE_LABELS,
    ...LESS_LABELS,
    ...TRANSLATION_LABELS,
    ...AD_LABELS,
    ...AUTH_CHROME_LABELS,
    "verified account",
    "0:00",
  ]),
);

/** Whole-line UI chrome, including a "Translated from <language>" prefix. */
export const NOISE_LINE = new RegExp(
  `^(?:(?:${alternatives(TRANSLATION_PREFIXES)}).{0,80}|(?:${alternatives(NOISE_WORDS)}))$`,
  "iu",
);

const UNAVAILABLE_KEYWORDS = [
  "unavailable",
  "not available",
  "no longer available",
  "unable to display",
  "deleted",
  "不可用",
  "無法顯示",
  "无法显示",
  "已被删除",
  "已被刪除",
  "已删除",
  "已刪除",
  "利用できません",
  "表示できません",
  "削除されました",
  "사용할 수 없",
  "삭제되었",
  "no está disponible",
  "no disponible",
  "n'est pas disponible",
  "n'est plus disponible",
  "indisponible",
  "nicht verfügbar",
  "nicht mehr verfügbar",
  "não está disponível",
  "indisponível",
  "non è disponibile",
  "niet beschikbaar",
  "niedostępny",
  "недоступен",
  "недоступний",
  "удалён",
  "удален",
  "kullanılamıyor",
  "silindi",
  "không khả dụng",
  "không còn khả dụng",
  "tidak tersedia",
  "telah dihapus",
  "غير متاح",
  "لم يعد متاح",
  "تم حذف",
  "ไม่สามารถใช้งานได้",
  "ถูกลบ",
  "לא זמין",
  "נמחק",
  "μη διαθέσιμο",
  "διαγράφηκε",
  "inte tillgänglig",
  "borttagen",
  "ei saatavilla",
  "poistettu",
  "ikke tilgængelig",
  "slettet",
  "ikke tilgjengelig",
  "nedostupné",
  "smazáno",
  "nem elérhető",
  "törölve",
  "indisponibil",
  "șters",
  "eliminado",
];

const UNAVAILABLE_SUBJECTS = [
  "post",
  "tweet",
  "publication",
  "publicación",
  "publicacion",
  "publicação",
  "publicatie",
  "postare",
  "beitrag",
  "wpis",
  "пост",
  "публикац",
  "запис",
  "gönderi",
  "bài đăng",
  "postingan",
  "منشور",
  "تويت",
  "โพสต์",
  "投稿",
  "ポスト",
  "게시물",
  "트윗",
  "פוסט",
  "ציוץ",
  "δημοσίευση",
  "inlägg",
  "julkaisu",
  "opslag",
  "indlæg",
  "příspěvek",
  "bejegyzés",
  "此帖",
  "這則",
  "此推文",
  "该帖",
  "该推文",
  "這篇",
  "这篇",
];

/** X's placeholder for a deleted, protected or otherwise missing post. */
export const UNAVAILABLE_QUOTE = new RegExp(
  `^(?=[\\s\\S]*(?:${alternatives(UNAVAILABLE_SUBJECTS)}))(?=[\\s\\S]*(?:${alternatives(UNAVAILABLE_KEYWORDS)}))[\\s\\S]{0,160}$`,
  "iu",
);

/** "Show more"/"See more" affordance in any supported locale. */
export const SHOW_MORE_TEXT = new RegExp(
  `^(?:…\\s*)?(?:${alternatives(MORE_LABELS)})$`,
  "iu",
);

/** A "Translated from <language>" prefix or a standalone translate control. */
export const TRANSLATION_MARKER = new RegExp(
  `^(?:(?:${alternatives(TRANSLATION_PREFIXES)}).{0,80}|(?:${alternatives([
    ...TRANSLATION_LABELS,
    "translated from",
  ])}))$`,
  "iu",
);

const VERIFIED_LABELS = [
  "verified",
  "verified account",
  "verified organization",
  "認証済み",
  "認証済みアカウント",
  "認証済み組織",
  "已认证账号",
  "已認證帳號",
  "已验证账号",
  "已驗證帳號",
  "已认证",
  "已認證",
  "인증된 계정",
  "인증된",
  "cuenta verificada",
  "perfil verificado",
  "compte vérifié",
  "compte verifie",
  "compte certifié",
  "verifiziertes konto",
  "verifizierter account",
  "verificeret konto",
  "geverifieerd account",
  "geverifieerd",
  "verificado",
  "verificada",
  "cont verificat",
  "zweryfikowane konto",
  "zweryfikowany",
  "подтверждённый аккаунт",
  "подтвержденный аккаунт",
  "подтверждённая учётная запись",
  "подтвержденный аккаунт",
  "doğrulanmış hesap",
  "doğrulanmış",
  "tài khoản đã xác minh",
  "đã xác minh",
  "akun terverifikasi",
  "terverifikasi",
  "حساب موثق",
  "موثّق",
  "موثق",
  "บัญชีที่ยืนยันแล้ว",
  "ยืนยันแล้ว",
  "חשבון מאומת",
  "מאומת",
  "επαληθευμένος λογαριασμός",
  "verifierat konto",
  "verifierad",
  "vahvistettu tili",
  "vahvistettu",
  "verifisert konto",
  "verifisert",
  "ověřený účet",
  "ověřeno",
  "ellenőrzött fiók",
  "ellenőrzött",
];

/** X's verified badge exposes this label on a span, SVG title or testid icon. */
export const VERIFIED_BADGE_LABEL = new RegExp(
  `^(?:${alternatives(VERIFIED_LABELS)})\\.?$`,
  "iu",
);

/**
 * Structural chrome signals on X (x.com/home, x.com/<handle>/status/<id>,
 * x.com/search). The labels are localized, but these shapes are not. The word
 * lists above remain only as fallbacks when no structural path applies.
 */

/** Current verified badge: an SVG referencing the verified sprite. */
export function isVerifiedBadgeSvg(node: Element): boolean {
  return (
    node.tagName.toLowerCase() === "svg" &&
    node.querySelector('use[href="#icon-verified-premium-color"]') !== null
  );
}

/**
 * Current "Show more": a <button lang="…"> that is a direct child of the
 * tweet's div[dir="auto"] text block.
 */
export function isShowMoreButton(node: Element): boolean {
  return (
    node.tagName.toLowerCase() === "button" &&
    node.hasAttribute("lang") &&
    node.parentElement?.getAttribute("dir") === "auto"
  );
}

/** The Grok glyph in the translation row (also used by "Explain this post"). */
export function isTranslationGlyph(node: Element): boolean {
  return node.tagName.toLowerCase() === "svg" && node.getAttribute("data-icon") === "icon-logo-grok";
}

/**
 * Current unavailable quoted post: an embedded-tweet frame rendered as a
 * button with no data-href, no nested article and no status link. A loaded
 * embedded frame is role="link" and has data-href plus the nested article.
 */
export function isUnavailableQuoteFrame(node: Element): boolean {
  if (!node.matches('[data-slot="embedded-tweet-frame"]')) return false;
  if (node.getAttribute("role") !== "button") return false;
  if (node.hasAttribute("data-href") || node.querySelector("article")) return false;
  return node.querySelector('a[href*="/status/"]') === null;
}

/** Structural evidence that a quote node contains a loaded post. */
export function hasLoadedQuoteStructure(node: Element): boolean {
  if (node.hasAttribute("data-href")) return true;
  return node.querySelector("article") !== null || node.querySelector('a[href*="/status/"]') !== null;
}

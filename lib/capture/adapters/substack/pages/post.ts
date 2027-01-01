import { buildDraft, postedLabelFrom, sourceContext } from "../../../adapter";
import type { Author, MediaRef, PostDraft, PostStats } from "../../../../types";
import { editedOf } from "../liststats";
import { articleLd, isPostDocument, ldString, postArticle, subscriberCount } from "../metadata";
import { extraDescription, postAuthor, postLang, postPermalink, postTextParts } from "../post";
import { postActionStats, withJsonLdInteractionStats } from "../stats";
import { postBodyText, substackMedia, substackVideoDuration } from "../textmedia";
import { documentHref, sourceNameForDocument } from "./common";
import { extractSubstackCard } from "./card";

/**
 * Substack post page — the article view (`/p/<slug>` on a publication's
 * subdomain or custom domain, and the publication's post page markup).
 * A post URL whose DOM is not a post article (e.g. a preview shell) falls
 * back to the card shape so the page still captures what it renders.
 */
export function extractSubstackPost(element: HTMLElement): PostDraft | null {
  const doc = element.ownerDocument ?? document;
  const article = postArticle(doc);
  const isPost = Boolean(article && isPostDocument(doc, article) && (element === article || article.contains(element) || element.contains(article)));
  if (!isPost || !article) return extractSubstackCard(element);

  const ld = articleLd(doc);
  const picked = postPermalink(doc, article, ld);
  if (!picked) return null;
  // The raw `ld` is only for discovering the permalink above. Every fact read
  // from JSON-LD (title, author, language, date, paywall, followers,
  // description, stats) must come from an Article record that describes this
  // exact post, never an unrelated featured/recommended article on the page.
  const matchedLd = articleLd(doc, picked.canonicalUrl);

  const parts = postTextParts(article, doc, matchedLd);
  const title = parts.title;
  const subtitle = parts.subtitle;
  let author: Author = postAuthor(article, doc, matchedLd);
  const body = postBodyText(article);
  const text = [title, subtitle, body].filter(Boolean).join("\n\n");
  const media: MediaRef[] = substackMedia(article, doc);
  const stats: PostStats | null = withJsonLdInteractionStats(postActionStats(article), matchedLd);
  const description = extraDescription(text, subtitle, doc, matchedLd);
  const lang = postLang(article, doc, matchedLd);
  const edited = editedOf(article);
  const subscribers = subscriberCount(matchedLd);
  if (subscribers !== undefined) author = { ...author, followers: subscribers };

  const directDate = postedLabelFrom(article);
  const { label, at } = directDate;
  const ldDate = ldString(matchedLd, "datePublished");
  let postedAt = at;
  // The rendered <time datetime> carries milliseconds while JSON-LD
  // datePublished only has whole seconds, so DOM is the more precise source
  // when present. JSON-LD still fills in an absent DOM timestamp.
  if (postedAt == null && ldDate) {
    const parsed = Date.parse(ldDate);
    if (Number.isFinite(parsed)) postedAt = parsed;
  }

  // Schema.org `isAccessibleForFree: false` is Substack's own statement that
  // the article is paywalled; only say so when the page really says it.
  const accessible = matchedLd?.["isAccessibleForFree"];
  const paywalled = accessible === false || accessible === "false" ? true : undefined;
  return buildDraft({
    platform: "substack",
    element,
    permalink: picked,
    author,
    text,
    media,
    context: sourceContext("post", sourceNameForDocument(), documentHref(doc)),
    postedLabel: label,
    postedAt,
    stats,
    durationSec: substackVideoDuration(article),
    lang,
    description,
    edited,
    paywalled,
  });
}

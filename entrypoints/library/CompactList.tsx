import { useLocale } from "@/lib/i18n";
import type { ParsedQuery } from "@/lib/search";
import type { CapturedPost } from "@/lib/types";
import PostRow from "./PostRow";

/**
 * Compact list view: one single-line preview per post, with no date headers
 * and no thumbnails — a feed-reader-style headline list for scanning.
 */
export default function CompactList({
  posts,
  parsed,
  selecting = false,
  selectedIds,
  onOpen,
  onAuthor,
  onTag,
  onToggleSelect,
  timeMode = "captured",
}: {
  posts: CapturedPost[];
  parsed: ParsedQuery;
  selecting?: boolean;
  selectedIds?: Set<string>;
  onOpen: (post: CapturedPost) => void;
  onAuthor: (post: CapturedPost) => void;
  onTag: (tag: string) => void;
  onToggleSelect?: (post: CapturedPost) => void;
  timeMode?: "captured" | "seen";
}) {
  const { t } = useLocale();
  return (
    <div className="compact-list">
      <div className="compact-head" aria-hidden="true">
        <span>{t("library.filters.time")}</span>
        <span>{t("library.section.platforms")}</span>
        <span>{t("library.section.authors")}</span>
        <span>{t("library.filters.content")}</span>
        <span />
      </div>
      {posts.map((post) => (
        <PostRow
          key={post.id}
          post={post}
          parsed={parsed}
          variant="compact"
          timeMode={timeMode}
          onOpen={onOpen}
          onAuthor={onAuthor}
          onTag={onTag}
          selecting={selecting}
          selected={selectedIds?.has(post.id) ?? false}
          onToggleSelect={onToggleSelect}
        />
      ))}
    </div>
  );
}

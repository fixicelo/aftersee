import type { DayGroup } from "@/lib/search";
import type { CapturedPost } from "@/lib/types";
import { useLocale } from "@/lib/i18n";
import { dayLabelText, postCountLabel } from "./helpers";
import PostCard from "./PostCard";

/**
 * Google-Photos-style card grid: one sticky date header per day. Tiles keep
 * the library's post order across platforms so switching layouts never
 * reshuffles the same posts. "Load more" grows `visibleCount`; tiles after the
 * cut are simply not rendered yet.
 */
export default function Gallery({
  groups,
  visibleCount,
  selecting,
  selectedIds,
  onOpen,
  onToggleSelect,
  timeMode = "captured",
}: {
  groups: DayGroup[];
  visibleCount: number;
  selecting: boolean;
  selectedIds: Set<string>;
  onOpen: (post: CapturedPost) => void;
  onToggleSelect: (post: CapturedPost) => void;
  timeMode?: "captured" | "seen";
}) {
  useLocale();
  let budget = visibleCount;

  return (
    <>
      {groups.map((day, index) => {
        if (budget <= 0) return null;
        const shown = day.posts.slice(0, budget);
        budget -= shown.length;
        return (
          <section className="gallery-day" key={`${day.day}:${index}`} aria-label={dayLabelText(day.label)}>
            <header className="gallery-day-head">
              <h2>{dayLabelText(day.label)}</h2>
              <span className="gallery-day-count">{postCountLabel(day.posts.length)}</span>
            </header>
            <div className="tile-grid">
              {shown.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  onOpen={onOpen}
                  selecting={selecting}
                  selected={selectedIds.has(post.id)}
                  onToggleSelect={onToggleSelect}
                  timeMode={timeMode}
                />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

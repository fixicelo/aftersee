import type { ParsedQuery } from "@/lib/search";
import type { TimelineGroup } from "@/lib/timeline";
import { takeTimelineGroups } from "@/lib/timeline";
import type { CapturedPost, CapturedProfile } from "@/lib/types";
import { useLocale } from "@/lib/i18n";
import { dayLabelText, postCountLabel, visitPageCountLabel } from "./helpers";
import PostRow from "./PostRow";
import ProfileVisitRow from "./ProfileVisitRow";

export default function Timeline({
  groups,
  parsed,
  visibleCount,
  onOpen,
  onAuthor,
  onTag,
  postAuthors,
  onShowPosts,
  selecting = false,
  selectedIds,
  onToggleSelect,
  timeMode = "captured",
}: {
  groups: TimelineGroup[];
  parsed: ParsedQuery;
  visibleCount: number;
  onOpen: (post: CapturedPost) => void;
  onAuthor: (post: CapturedPost) => void;
  onTag: (tag: string) => void;
  postAuthors: Set<string>;
  onShowPosts: (profile: CapturedProfile) => void;
  selecting?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (post: CapturedPost) => void;
  timeMode?: "captured" | "seen";
}) {
  useLocale();
  const visible = takeTimelineGroups(groups, visibleCount);

  return (
    <div className="timeline">
      {visible.map(({ group, items }, index) => {
        const visitCount = group.items.filter((item) => item.kind === "visit").length;
        const postCount = group.items.length - visitCount;
        const counts = [
          postCount > 0 ? postCountLabel(postCount) : null,
          visitCount > 0 ? visitPageCountLabel(visitCount) : null,
        ].filter(Boolean);
        return (
          <section className="day" key={`${group.day}:${index}`} aria-label={dayLabelText(group.label)}>
            <header className="day-head">
              <h2 className="day-title">{dayLabelText(group.label)}</h2>
              <span className="day-count">{counts.join(" · ")}</span>
              <span className="day-line" aria-hidden="true" />
            </header>
            <div className="day-rows">
              {items.map((item) =>
                item.kind === "post" ? (
                  <PostRow
                    key={`post:${item.post.id}`}
                    post={item.post}
                    parsed={parsed}
                    timeMode={timeMode}
                    onOpen={onOpen}
                    onAuthor={onAuthor}
                    onTag={onTag}
                    selecting={selecting}
                    selected={selectedIds?.has(item.post.id) ?? false}
                    onToggleSelect={onToggleSelect}
                  />
                ) : (
                  <ProfileVisitRow
                    key={`visit:${item.profile.id}`}
                    profile={item.profile}
                    postAuthors={postAuthors}
                    onShowPosts={onShowPosts}
                  />
                ),
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

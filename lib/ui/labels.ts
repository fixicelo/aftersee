import type { PostKind, Surface } from "../types";

export const KIND_LABEL: Record<PostKind, string> = {
  post: "Post",
  article: "Article",
  reel: "Reel",
  video: "Video",
  photo: "Photo",
  story: "Story",
  thread: "Thread",
  note: "Note",
  unknown: "Card",
};

export const SURFACE_LABEL: Record<Surface, string> = {
  home: "Home feed",
  profile: "Profile",
  group: "Group",
  forum: "Forum",
  explore: "Explore",
  reels: "Reels",
  search: "Search",
  saved: "Saved",
  post: "Post page",
  unknown: "Feed",
};

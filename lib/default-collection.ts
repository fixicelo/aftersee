import {
  addPostsToCollection,
  getAllPosts,
  getCollections,
  removePostsFromCollection,
  saveCollection,
} from "./db";
import { DEFAULT_COLLECTION_ID } from "./collections";
import type { Collection } from "./types";

/**
 * A real, user-visible collection that keeps saved posts together. It is
 * created lazily on the first save, so users who never save a post do not get
 * an extra empty collection in their sidebar.
 */
export { DEFAULT_COLLECTION_ID };

let defaultCollectionQueue: Promise<unknown> = Promise.resolve();

/** Serialize default-collection mutations so two quick saves cannot clobber each other. */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = defaultCollectionQueue.then(task, task);
  defaultCollectionQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function addSavedPostsToDefaultCollection(postIds: string[], name: string): Promise<Collection | undefined> {
  const ids = Array.from(new Set(postIds));
  if (ids.length === 0) return Promise.resolve(undefined);
  return enqueue(async () => {
    const existing = (await getCollections()).find((collection) => collection.id === DEFAULT_COLLECTION_ID);
    if (!existing) {
      const now = Date.now();
      // Seed from posts saved before this collection existed, so introducing
      // the default collection does not leave older bookmarks behind.
      const seeded = (await getAllPosts()).filter((post) => post.saved).map((post) => post.id);
      const created = await saveCollection({
        id: DEFAULT_COLLECTION_ID,
        name: name.trim() || "Saved",
        postIds: [...new Set([...ids, ...seeded])],
        createdAt: now,
        updatedAt: now,
      });
      if (!created) return undefined;
      // saveCollection creates the collection; the saved flag mirrors its
      // membership, so run the (idempotent) default-collection add for the
      // requested posts to mark them saved in the same flow.
      return addPostsToCollection(created.id, ids);
    }
    // Also run when every id is already a member: the saved flag may have
    // drifted from the stored collection membership, and this call is an
    // explicit "these are saved".
    return addPostsToCollection(existing.id, ids);
  });
}

export function addSavedPostToDefaultCollection(postId: string, name: string): Promise<Collection | undefined> {
  return addSavedPostsToDefaultCollection([postId], name);
}

export function removeSavedPostsFromDefaultCollection(postIds: string[]): Promise<Collection | undefined> {
  const ids = Array.from(new Set(postIds));
  if (ids.length === 0) return Promise.resolve(undefined);
  return enqueue(async () => {
    const existing = (await getCollections()).find((collection) => collection.id === DEFAULT_COLLECTION_ID);
    if (!existing) return existing;
    // Same as above for the reverse direction: the caller is explicitly
    // unsaving these ids, so clear their flags even if membership was stale.
    return removePostsFromCollection(existing.id, ids);
  });
}

export function removeSavedPostFromDefaultCollection(postId: string): Promise<Collection | undefined> {
  return removeSavedPostsFromDefaultCollection([postId]);
}

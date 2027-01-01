import { useState } from "react";
import { safeImageSrc } from "@/lib/url";

/** A remote avatar that falls back to initials once the CDN refuses it. */
export default function PersonAvatar({ name, avatar }: { name: string; avatar?: string }) {
  const [broken, setBroken] = useState(false);
  const src = broken ? undefined : safeImageSrc(avatar);
  if (!src) return <span aria-hidden="true">{initials(name)}</span>;
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

function initials(name: string): string {
  const parts = name
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]![0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1]![0] ?? "" : "";
  return `${first}${last}`.toUpperCase();
}

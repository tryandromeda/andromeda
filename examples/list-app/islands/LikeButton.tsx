/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Server-rendered with the real liked state, then hydrated to toggle via fetch.

import { Heart } from "lucide-preact";
import { useState } from "preact/hooks";

function Icon({ name }: { name: "heart" | "heart-fill" }) {
  return (
    <span className="icon">
      <Heart size="1em" fill={name === "heart-fill" ? "currentColor" : "none"} aria-hidden="true" />
    </span>
  );
}

export interface LikeButtonProps {
  listId: number;
  initialLiked: boolean;
  initialCount: number;
}

export default function LikeButton({ listId, initialLiked, initialCount }: LikeButtonProps) {
  const [liked, setLiked] = useState(initialLiked);
  const [count, setCount] = useState(initialCount);
  const [pending, setPending] = useState(false);

  const toggle = () => {
    if (pending) return;
    setPending(true);
    fetch(`/lists/${listId}/like`, { method: liked ? "DELETE" : "POST" })
      .then((res) => {
        if (res.status === 403) {
          location.href = "/login";
          return null;
        }
        return res.json();
      })
      .then((data: { liked: boolean; count: number } | null) => {
        if (!data) return;
        setLiked(data.liked);
        setCount(data.count);
      })
      .catch((err: Error) => console.error("like toggle failed:", err))
      .finally(() => setPending(false));
  };

  return (
    <button type="button" className={liked ? "like-button liked" : "like-button"} onClick={toggle}>
      <Icon name={liked ? "heart-fill" : "heart"} /> {count}
    </button>
  );
}

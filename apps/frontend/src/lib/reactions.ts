import type { Reaction } from "@cisco-disco/backend/realtime";

export const REACTION_EMOJI: Record<Reaction, string> = {
  thumbs_up: "👍",
  heart: "❤️",
  laugh: "😂",
  wow: "😮",
  sad: "😢"
};

export const REACTIONS = Object.keys(REACTION_EMOJI) as Reaction[];

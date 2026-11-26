import { Notify, copyToClipboard } from "quasar";

// "hi @ed !" -> ["hi ", "@ed", " !"]
// The same rule decides what is highlighted and who gets a mention notification
export function splitMentions(content: string): string[] {
  return content.split(/(@[\w.-]+)/).filter(part => part !== "");
}

export function mentions(content: string, nickname: string | undefined) {
  return !!nickname && splitMentions(content).includes(`@${nickname}`);
}

// "@ed" -> "ed", ready to paste into /invite, /kick, ...
// Clicking a tag does this in messages and in announcements.
export async function copyNickname(mention: string) {
  const nickname = mention.slice(1);
  try {
    await copyToClipboard(nickname);
    Notify.create({ type: "positive", message: `Copied ${nickname}` });
  } catch {
    Notify.create({ type: "negative", message: "Could not copy the nickname" });
  }
}

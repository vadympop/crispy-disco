import { Notify, copyToClipboard } from "quasar";

// "hi @ed !" -> ["hi ", "@ed", " !"]
export function splitMentions(content: string): string[] {
  return content.split(/(@[\w.-]+)/).filter(part => part !== "");
}

export function mentions(content: string, nickname: string | undefined) {
  return !!nickname && splitMentions(content).includes(`@${nickname}`);
}

export async function copyNickname(mention: string) {
  const nickname = mention.slice(1);
  try {
    await copyToClipboard(nickname);
    Notify.create({ type: "positive", message: `Copied ${nickname}` });
  } catch {
    Notify.create({ type: "negative", message: "Could not copy the nickname" });
  }
}

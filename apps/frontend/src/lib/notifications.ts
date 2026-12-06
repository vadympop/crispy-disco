import { AppVisibility, Notify } from "quasar";
import type { Router } from "vue-router";
import type { Channel, Message, User } from "@/types/api";
import { avatarSrc } from "@/lib/avatar";
import { mentions } from "@/lib/mentions";
import { LOCALSTORAGE_KEYS } from "@/lib/storage-keys";

// https://developer.mozilla.org/en-US/docs/Web/API/Notification

const SNIPPET_LENGTH = 100;
const APP_ICON = "/icons/web-app-manifest-192x192.png";

export function notificationsSupported(): boolean {
  return "Notification" in window;
}

export function notificationPermission(): NotificationPermission {
  return notificationsSupported() ? Notification.permission : "denied";
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!notificationsSupported()) {
    return "denied";
  }
  return Notification.requestPermission();
}

export function offerNotifications() {
  if (notificationPermission() !== "default") {
    return;
  }
  try {
    if (localStorage.getItem(LOCALSTORAGE_KEYS.notificationsOffered)) {
      return;
    }
    localStorage.setItem(LOCALSTORAGE_KEYS.notificationsOffered, "1");
  } catch {
    return;
  }

  Notify.create({
    message:
      "Get notified about new messages while the app is in the background?",
    timeout: 0,
    actions: [
      {
        label: "Enable",
        color: "white",
        handler: () => void requestNotificationPermission()
      },
      { label: "Not now", color: "white" }
    ]
  });
}

function wantsNotification(message: Message, me: User | null): boolean {
  if (!me || message.author.id === me.id || me.status === "dnd") {
    return false;
  }
  return !me.notifyMentionsOnly || mentions(message.content, me.nickname);
}

// https://quasar.dev/quasar-plugins/app-visibility
export function shouldNotify(message: Message, me: User | null): boolean {
  return (
    !AppVisibility.appVisible &&
    notificationPermission() === "granted" &&
    wantsNotification(message, me)
  );
}

export function shouldShowToast(
  message: Message,
  me: User | null,
  openChannelId: string | undefined
): boolean {
  return (
    AppVisibility.appVisible &&
    message.channelId !== openChannelId &&
    wantsNotification(message, me)
  );
}

export function showMessageToast(message: Message, channel: Channel) {
  const from = message.author.nickname;
  Notify.create({
    type: "info",
    message: channel.isDirect
      ? `You have a new message from ${from}`
      : `You have a new message from ${from} in #${channel.name}`
  });
}

function snippet(content: string): string {
  return content.length > SNIPPET_LENGTH
    ? `${content.slice(0, SNIPPET_LENGTH)}…`
    : content;
}

export async function showMessageNotification(
  message: Message,
  channel: Channel,
  router: Router
) {
  const sender = message.author.nickname;
  const title = channel.isDirect ? sender : `${sender} in #${channel.name}`;
  const url = `/channels/${encodeURIComponent(channel.name)}`;
  const options: NotificationOptions = {
    body: snippet(message.content),
    icon: avatarSrc(message.author.avatarUrl) ?? APP_ICON,
    tag: channel.id,
    data: { url }
  };

  // https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/showNotification
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration) {
    await registration.showNotification(title, options);
    return;
  }

  const notification = new Notification(title, options);
  notification.onclick = () => {
    window.focus();
    void router.push(url);
    notification.close();
  };
}

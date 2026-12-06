import { watch } from "vue";
import { defineBoot } from "#q-app";
import { socket } from "@/lib/socket";
import {
  shouldNotify,
  shouldShowToast,
  showMessageNotification,
  showMessageToast
} from "@/lib/notifications";
import type { Message } from "@/types/api";
import { useAuthStore } from "@/stores/auth-store";
import { useChatStore } from "@/stores/chat-store";
import { useUsersStore } from "@/stores/users-store";

export default defineBoot(({ router }) => {
  const auth = useAuthStore();
  const chat = useChatStore();
  const users = useUsersStore();

  watch(
    () => auth.isLoggedIn && auth.me?.status !== "offline",
    shouldConnect => {
      if (shouldConnect) {
        socket.connect();
      } else {
        socket.disconnect();
      }
    },
    { immediate: true }
  );

  let connectedBefore = false;
  socket.on("connect", () => {
    if (connectedBefore) {
      void chat.resync();
    }
    connectedBefore = true;
  });

  function leaveChannelPage(name: string | undefined) {
    const params = router.currentRoute.value.params;
    if (name && "name" in params && params.name === name) {
      void router.push("/channels");
    }
  }

  function openChannelId(): string | undefined {
    const params = router.currentRoute.value.params;
    return "name" in params ? chat.findChannel(params.name)?.id : undefined;
  }

  function notifyAboutMessage(message: Message) {
    // every announcement except bans
    if (message.type === "general" && message.content.includes("banned")) {
      return;
    }
    const channel = chat.channels.find(c => c.id === message.channelId);
    if (!channel) {
      return;
    }
    if (shouldNotify(message, auth.me)) {
      void showMessageNotification(message, channel, router);
    } else if (shouldShowToast(message, auth.me, openChannelId())) {
      showMessageToast(message, channel);
    }
  }

  socket.on("typing", ({ channelId, user, text }) =>
    chat.onTyping(channelId, user, text)
  );
  socket.on("message:new", message => {
    chat.addMessage(message);
    notifyAboutMessage(message);
  });
  socket.on("message:updated", message => chat.onMessageUpdated(message));
  socket.on("message:deleted", ({ channelId, messageId }) =>
    chat.onMessageDeleted(channelId, messageId)
  );
  socket.on("message:reactions", ({ channelId, messageId, reactions }) =>
    chat.onMessageReactions(channelId, messageId, reactions)
  );
  socket.on("channel:invited", channel => chat.onChannelInvited(channel));
  socket.on("channel:added", channel => chat.onChannelAdded(channel));
  socket.on("channel:removed", ({ channelId, reason }) =>
    leaveChannelPage(chat.onChannelRemoved(channelId, reason))
  );
  socket.on("channel:deleted", ({ channelId }) =>
    leaveChannelPage(chat.onChannelDeleted(channelId))
  );
  socket.on("user:status", ({ userId, status }) => {
    auth.onStatusChanged(userId, status);
    users.onStatusChanged(userId, status);
  });
});

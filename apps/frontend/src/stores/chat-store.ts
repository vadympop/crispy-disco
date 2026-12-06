import { defineStore, acceptHMRUpdate } from "pinia";
import { computed, ref } from "vue";
import { Notify } from "quasar";
import type { Channel, Message, PublicProfile, UserSummary } from "@/types/api";
import type {
  Reaction,
  ReactionGroup,
  RemovedReason
} from "@cisco-disco/backend/realtime";
import { client } from "@/lib/client";
import { useAuthStore } from "@/stores/auth-store";
import { parseCommand } from "@/lib/commands";

const PAGE_SIZE = 30;
const CATCH_UP_PAGE_SIZE = 100;
const DRAFT_TIMEOUT_MS = 5000;

export interface TypingDraft {
  userId: string;
  nickname: string;
  text: string;
}

export interface CommandResult {
  navigateTo?: string;
  showMembers?: boolean;
}

function notifyError(message: string) {
  Notify.create({ type: "negative", message });
}

function notifyInfo(message: string) {
  Notify.create({ type: "info", message });
}

export const useChatStore = defineStore("chat", () => {
  const auth = useAuthStore();
  const channels = ref<Channel[]>([]);
  const isLoadingChannels = ref(false);
  const drafts = ref<Record<string, TypingDraft[]>>({});
  const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const messagesByChannel = ref<Record<string, Message[]>>({});

  const editing = ref<Message | null>(null);

  const sortedChannels = computed(() =>
    [...channels.value].sort((a, b) => {
      if (a.invited !== b.invited) {
        return a.invited ? -1 : 1;
      }
      return b.lastMessageAt.localeCompare(a.lastMessageAt);
    })
  );

  async function fetchChannels() {
    isLoadingChannels.value = true;
    try {
      const result = await client.api.channels.index({});
      channels.value = result.data;
    } finally {
      isLoadingChannels.value = false;
    }
  }

  function findChannel(name: string) {
    return channels.value.find(channel => channel.name === name);
  }

  function directPartner(channel: Channel) {
    if (!channel.isDirect) {
      return undefined;
    }
    return channel.members?.find(member => member.id !== auth.userId);
  }

  function channelTitle(channel: Channel): string {
    return directPartner(channel)?.nickname ?? channel.name;
  }

  function channelLabel(name: string): string {
    const channel = findChannel(name);
    if (!channel) {
      return `#${name}`;
    }
    return channel.isDirect ? channelTitle(channel) : `#${channel.name}`;
  }

  function isAdmin(channel: Channel) {
    return channel.isDirect || channel.creator.id === auth.userId;
  }

  function upsertChannel(channel: Channel) {
    const index = channels.value.findIndex(c => c.name === channel.name);
    if (index === -1) {
      channels.value.push(channel);
    } else {
      channels.value[index] = channel;
    }
  }

  async function fetchMembers(channelName: string): Promise<PublicProfile[]> {
    const channel = findChannel(channelName);
    if (!channel) {
      return [];
    }
    const result = await client.api.channels.members({
      params: { id: channel.id }
    });
    return result.data;
  }

  function messagesOf(channelName: string): Message[] {
    const channel = findChannel(channelName);
    return channel ? (messagesByChannel.value[channel.id] ?? []) : [];
  }

  async function loadOlder(channelName: string): Promise<boolean> {
    const channel = findChannel(channelName);
    if (!channel) {
      return false;
    }
    const before = messagesOf(channelName)[0]?.cursor ?? undefined;

    const result = await client.api.messages.index({
      params: { id: channel.id },
      query: { before, limit: PAGE_SIZE }
    });
    const { messages, hasMore } = result.data;

    const loaded = messagesByChannel.value[channel.id] ?? [];
    const loadedIds = new Set(loaded.map(message => message.id));
    messagesByChannel.value[channel.id] = [
      ...messages.filter(message => !loadedIds.has(message.id)),
      ...loaded
    ];
    return hasMore;
  }

  function addMessage(message: Message) {
    const loaded = messagesByChannel.value[message.channelId] ?? [];
    if (loaded.some(m => m.id === message.id)) {
      return;
    }
    messagesByChannel.value[message.channelId] = [...loaded, message];
    if (message.type === "simple") {
      removeDraft(message.channelId, message.author.id);
    }

    const channel = channels.value.find(c => c.id === message.channelId);
    if (channel && message.createdAt) {
      channel.lastMessageAt = message.createdAt;
    }
  }

  function onMessageUpdated(message: Message) {
    const loaded = messagesByChannel.value[message.channelId] ?? [];
    const index = loaded.findIndex(m => m.id === message.id);
    if (index !== -1) {
      loaded[index] = message;
    }
  }

  function onMessageDeleted(channelId: string, messageId: string) {
    const loaded = messagesByChannel.value[channelId];
    if (loaded) {
      messagesByChannel.value[channelId] = loaded.filter(
        m => m.id !== messageId
      );
    }
    if (editing.value?.id === messageId) {
      stopEditing();
    }
  }

  function canEdit(message: Message): boolean {
    return message.author.id === auth.userId;
  }

  function startEditing(message: Message) {
    editing.value = message;
  }

  function stopEditing() {
    editing.value = null;
  }

  async function editMessage(message: Message, content: string) {
    if (content === message.content) {
      return;
    }
    const result = await client.api.messages.update({
      params: { id: message.channelId, messageId: message.id },
      body: { content }
    });
    onMessageUpdated(result.data);
  }

  function canDelete(message: Message): boolean {
    if (message.author.id === auth.userId) {
      return true;
    }
    const channel = channels.value.find(c => c.id === message.channelId);
    return (
      channel !== undefined &&
      !channel.isDirect &&
      channel.creator.id === auth.userId
    );
  }

  async function deleteMessage(message: Message) {
    await client.api.messages.destroy({
      params: { id: message.channelId, messageId: message.id }
    });
    onMessageDeleted(message.channelId, message.id);
  }

  function onMessageReactions(
    channelId: string,
    messageId: string,
    reactions: ReactionGroup[]
  ) {
    const message = messagesByChannel.value[channelId]?.find(
      m => m.id === messageId
    );
    if (message) {
      message.reactions = reactions;
    }
  }

  function hasReacted(message: Message, reaction: Reaction): boolean {
    const userId = auth.userId;
    return message.reactions.some(
      group =>
        group.reaction === reaction &&
        userId !== undefined &&
        group.userIds.includes(userId)
    );
  }

  async function toggleReaction(message: Message, reaction: Reaction) {
    const params = {
      id: message.channelId,
      messageId: message.id,
      reaction
    };
    const result = hasReacted(message, reaction)
      ? await client.api.messageReactions.destroy({ params })
      : await client.api.messageReactions.store({ params });
    onMessageReactions(message.channelId, message.id, result.data.reactions);
  }

  async function sendMessage(channelName: string, text: string) {
    const channel = findChannel(channelName);
    if (!channel || channel.invited) {
      notifyError("You can only post in channels you are a member of");
      return;
    }

    const result = await client.api.messages.store({
      params: { id: channel.id },
      body: { content: text }
    });
    addMessage(result.data);
  }

  async function joinChannel(
    name: string,
    isPrivate: boolean
  ): Promise<boolean> {
    const mine = findChannel(name);
    if (mine && !mine.invited) {
      return true;
    }

    const result = await client.api.channels.join({
      body: { name, isPrivate }
    });
    const { channel, created } = result.data;
    upsertChannel(channel);

    if (created) {
      notifyInfo(
        `Created ${channel.isPrivate ? "private" : "public"} channel #${name}`
      );
    } else {
      notifyInfo(`Joined #${name}`);
    }
    return true;
  }

  async function startDirectChat(userId: string): Promise<string> {
    const result = await client.api.channels.direct({
      body: { userId }
    });
    upsertChannel(result.data);
    return result.data.name;
  }

  function removeChannel(name: string) {
    channels.value = channels.value.filter(channel => channel.name !== name);
  }

  function forgetChannel(name: string): boolean {
    const channel = findChannel(name);
    if (!channel) {
      return false;
    }
    delete messagesByChannel.value[channel.id];
    for (const draft of drafts.value[channel.id] ?? []) {
      removeDraft(channel.id, draft.userId);
    }
    removeChannel(name);
    return true;
  }

  async function leaveChannel(name: string): Promise<boolean> {
    const channel = findChannel(name);
    if (!channel) {
      return false;
    }

    const label = channelLabel(name);
    const { channelDeleted } = await client.api.channels.cancel({
      params: { id: channel.id }
    });
    if (forgetChannel(name)) {
      notifyInfo(channelDeleted ? `${label} was deleted` : `You left ${label}`);
    }
    return true;
  }

  async function deleteChannel(name: string): Promise<boolean> {
    const channel = findChannel(name);
    if (!channel) {
      return false;
    }

    const label = channelLabel(name);
    await client.api.channels.destroy({ params: { id: channel.id } });
    if (forgetChannel(name)) {
      notifyInfo(`${label} was deleted`);
    }
    return true;
  }


  function onChannelInvited(channel: Channel) {
    upsertChannel(channel);
    notifyInfo(`You were invited to #${channel.name}`);
  }

  function onChannelAdded(channel: Channel) {
    upsertChannel(channel);
  }

  function onChannelRemoved(
    channelId: string,
    reason: RemovedReason
  ): string | undefined {
    const channel = channels.value.find(c => c.id === channelId);
    if (!channel) {
      return undefined;
    }
    forgetChannel(channel.name);
    notifyInfo(
      reason === "banned"
        ? `You were banned from #${channel.name}`
        : `You were removed from #${channel.name}`
    );
    return channel.name;
  }

  function onChannelDeleted(channelId: string): string | undefined {
    const channel = channels.value.find(c => c.id === channelId);
    if (!channel) {
      return undefined;
    }
    const label = channelLabel(channel.name);
    forgetChannel(channel.name);
    notifyInfo(`${label} was deleted`);
    return channel.name;
  }

  function acceptInvite(name: string): Promise<boolean> {
    return joinChannel(name, false);
  }

  async function declineInvite(name: string) {
    const channel = findChannel(name);
    if (!channel) {
      return;
    }
    await client.api.channels.decline({ params: { id: channel.id } });
    removeChannel(name);
  }

  function onUserUpdated(user: UserSummary) {
    const update = (target: UserSummary) => {
      if (target.id === user.id) {
        target.nickname = user.nickname;
        target.avatarUrl = user.avatarUrl;
      }
    };

    for (const list of Object.values(messagesByChannel.value)) {
      list.forEach(message => update(message.author));
    }
    for (const channel of channels.value) {
      update(channel.creator);
      channel.members?.forEach(update);
    }
  }


  async function invite(channel: Channel, nickname: string) {
    const result = await client.api.channels.invite({
      params: { id: channel.id },
      body: { nickname }
    });
    notifyInfo(
      result.data.unbanned
        ? `${nickname} is no longer banned and was invited to #${channel.name}`
        : `${nickname} was invited to #${channel.name}`
    );
  }

  async function revoke(channel: Channel, nickname: string) {
    await client.api.channels.revoke({
      params: { id: channel.id },
      body: { nickname }
    });
    notifyInfo(`${nickname} was removed from #${channel.name}`);
  }

  async function kick(channel: Channel, nickname: string) {
    const result = await client.api.channels.kick({
      params: { id: channel.id },
      body: { nickname }
    });
    const { banned, votes, required } = result.data;
    if (!banned) {
      notifyInfo(`Kick vote for ${nickname}: ${votes}/${required}`);
    }
  }

  async function runCommand(
    input: string,
    channelName: string | null
  ): Promise<CommandResult> {
    const command = parseCommand(input);
    if (!command) {
      return {};
    }
    const [firstArg, secondArg] = command.args;

    if (command.name === "join") {
      if (!firstArg) {
        notifyError("Usage: /join channelName [private]");
        return {};
      }
      const ok = await joinChannel(firstArg, secondArg === "private");
      return ok ? { navigateTo: `/channels/${firstArg}` } : {};
    }

    // Every other command needs an open channel
    const channel = channelName ? findChannel(channelName) : undefined;
    if (!channel) {
      notifyError("Open a channel first");
      return {};
    }

    const isMembership = ["invite", "revoke", "kick"].includes(command.name);
    if (channel.isDirect && isMembership) {
      notifyError(`/${command.name} is not available in a direct chat`);
      return {};
    }

    switch (command.name) {
      case "invite":
      case "revoke":
      case "kick": {
        if (!firstArg) {
          notifyError(`Usage: /${command.name} nickName`);
          return {};
        }
        if (command.name === "invite") {
          await invite(channel, firstArg);
        } else if (command.name === "revoke") {
          await revoke(channel, firstArg);
        } else {
          await kick(channel, firstArg);
        }
        return {};
      }
      case "list":
        return { showMembers: true };
      case "cancel":
        return (await leaveChannel(channel.name))
          ? { navigateTo: "/channels" }
          : {};
      case "quit":
        return (await deleteChannel(channel.name))
          ? { navigateTo: "/channels" }
          : {};
      default:
        notifyError(`Unknown command /${command.name}`);
        return {};
    }
  }

  function draftsOf(channelName: string): TypingDraft[] {
    const channel = findChannel(channelName);
    return channel ? (drafts.value[channel.id] ?? []) : [];
  }

  function onTyping(
    channelId: string,
    user: { id: string; nickname: string },
    text: string
  ) {
    // my own drafts from another tab
    if (user.id === auth.userId) {
      return;
    }
    if (text === "") {
      removeDraft(channelId, user.id);
      return;
    }

    drafts.value[channelId] ??= [];
    const list = drafts.value[channelId];
    const draft = list.find(d => d.userId === user.id);
    if (draft) {
      draft.text = text;
    } else {
      list.push({ userId: user.id, nickname: user.nickname, text });
    }

    const key = `${channelId}:${user.id}`;
    clearTimeout(draftTimers.get(key));
    draftTimers.set(
      key,
      setTimeout(() => removeDraft(channelId, user.id), DRAFT_TIMEOUT_MS)
    );
  }

  function removeDraft(channelId: string, userId: string) {
    const key = `${channelId}:${userId}`;
    clearTimeout(draftTimers.get(key));
    draftTimers.delete(key);

    const list = drafts.value[channelId];
    if (list) {
      drafts.value[channelId] = list.filter(d => d.userId !== userId);
    }
  }

  async function resync() {
    await fetchChannels();

    for (const channelId of Object.keys(messagesByChannel.value)) {
      const channel = channels.value.find(c => c.id === channelId);
      if (!channel || channel.invited) {
        // removed or deleted while I was away
        delete messagesByChannel.value[channelId];
        delete drafts.value[channelId];
      } else {
        await catchUp(channelId);
      }
    }
  }

  async function catchUp(channelId: string) {
    let after = messagesByChannel.value[channelId]?.at(-1)?.cursor;
    let hasMore = true;
    while (after && hasMore) {
      const result = await client.api.messages.index({
        params: { id: channelId },
        query: { after, limit: CATCH_UP_PAGE_SIZE }
      });
      const { messages } = result.data;
      for (const message of messages) {
        addMessage(message);
      }
      hasMore = result.data.hasMore;
      after = messages.at(-1)?.cursor;
    }
  }

  function reset() {
    channels.value = [];
    messagesByChannel.value = {};
    for (const timer of draftTimers.values()) {
      clearTimeout(timer);
    }
    draftTimers.clear();
    drafts.value = {};
    stopEditing();
  }

  return {
    channels,
    isLoadingChannels,
    fetchChannels,
    messagesByChannel,
    sortedChannels,
    findChannel,
    directPartner,
    channelTitle,
    channelLabel,
    isAdmin,
    fetchMembers,
    messagesOf,
    loadOlder,
    addMessage,
    onMessageUpdated,
    onMessageDeleted,
    canDelete,
    deleteMessage,
    editing,
    canEdit,
    startEditing,
    stopEditing,
    editMessage,
    onMessageReactions,
    hasReacted,
    toggleReaction,
    sendMessage,
    joinChannel,
    leaveChannel,
    deleteChannel,
    acceptInvite,
    startDirectChat,
    declineInvite,
    onUserUpdated,
    runCommand,
    resync,
    onChannelInvited,
    onChannelAdded,
    onChannelRemoved,
    onChannelDeleted,
    draftsOf,
    onTyping,
    reset
  };
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useChatStore, import.meta.hot));
}

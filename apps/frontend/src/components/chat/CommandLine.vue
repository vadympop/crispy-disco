<template>
  <div class="command-line q-px-md q-pb-sm">
    <div v-if="showSuggestions" class="suggestions q-mb-xs">
      <q-list ref="suggestionList" dense class="suggestion-items">
        <q-item
          v-for="(command, i) in suggestions"
          :key="command.usage"
          clickable
          :active="i === activeIndex"
          active-class="suggestion-active"
          @mouseenter="activeIndex = i"
          @click="pickSuggestion(command.usage)"
        >
          <q-item-section>
            <q-item-label class="text-weight-medium">{{
              command.usage
            }}</q-item-label>
          </q-item-section>
          <q-item-section side>
            <q-item-label caption>{{ command.description }}</q-item-label>
          </q-item-section>
        </q-item>
      </q-list>
      <div class="suggestion-hint gt-xs">
        <kbd>↑</kbd><kbd>↓</kbd> navigate · <kbd>Enter</kbd> or
        <kbd>Tab</kbd> select · <kbd>Esc</kbd> close
      </div>
    </div>

    <div
      v-if="chat.editing"
      class="edit-banner row no-wrap items-center q-mb-xs"
    >
      <q-icon name="edit" size="20px" class="q-mr-sm" />
      <div class="col" style="min-width: 0">
        <div class="text-caption text-weight-bold">Editing message</div>
        <div class="ellipsis edit-banner-text">{{ chat.editing.content }}</div>
      </div>
      <q-btn
        flat
        dense
        round
        icon="close"
        aria-label="Cancel editing"
        @click="chat.stopEditing()"
      />
    </div>

    <q-input
      ref="inputRef"
      v-model="text"
      outlined
      dense
      autogrow
      rounded
      class="command-input"
      :placeholder="placeholder"
      @keydown="onKeydown"
    >
      <template #prepend>
        <q-icon :name="inputIcon" />
      </template>
      <template #append>
        <q-btn
          flat
          dense
          round
          :icon="chat.editing ? 'check' : 'send'"
          color="white"
          :aria-label="chat.editing ? 'Save' : 'Send'"
          :disable="!canSend"
          @click="submit"
        />
      </template>
    </q-input>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  useTemplateRef,
  watch
} from "vue";
import { useRouter } from "vue-router";
import type { QInput, QList } from "quasar";
import { COMMANDS } from "@/lib/commands";
import { socket } from "@/lib/socket";
import { useChatStore } from "@/stores/chat-store";
import type { Message } from "@/types/api";

const DRAFT_INTERVAL_MS = 300;

const props = defineProps<{ channel: string | null }>();
const emit = defineEmits<{ showMembers: [] }>();

const chat = useChatStore();
const router = useRouter();
const inputRef = useTemplateRef<QInput>("inputRef");
const suggestionList = useTemplateRef<QList>("suggestionList");

const text = ref("");
const activeIndex = ref(0);
const dismissed = ref(false);

const isCommand = computed(
  () => !chat.editing && text.value.trimStart().startsWith("/")
);

const saving = ref(false);

const canSend = computed(() => {
  if (text.value.trim() === "" || saving.value) {
    return false;
  }
  return chat.editing !== null || isCommand.value || props.channel !== null;
});

const placeholder = computed(() => {
  if (chat.editing) {
    return "Edit message";
  }
  return props.channel
    ? `Type / for commands`
    : "Type /join channelName to get started";
});

const inputIcon = computed(() => {
  if (chat.editing) {
    return "edit";
  }
  return isCommand.value ? "terminal" : "chat";
});

const suggestions = computed(() => {
  const value = text.value.trimStart();
  if (!isCommand.value || value.includes(" ")) {
    return [];
  }
  return COMMANDS.filter(command => command.usage.startsWith(value));
});

function pickSuggestion(usage: string) {
  text.value = `${commandName(usage)} `;
  inputRef.value?.focus();
}

const showSuggestions = computed(
  () => suggestions.value.length > 0 && !dismissed.value
);

watch(suggestions, () => {
  activeIndex.value = 0;
});

watch(text, () => {
  dismissed.value = false;
  sendDraft();
});

let draftBeforeEdit = "";

watch(
  () => chat.editing,
  async (message, previous) => {
    if (message) {
      if (!previous) {
        draftBeforeEdit = text.value;
      }
      text.value = message.content;
      await nextTick();
      inputRef.value?.focus();
    } else if (previous) {
      text.value = draftBeforeEdit;
      draftBeforeEdit = "";
    }
  }
);

let lastSentAt = 0;
let lastSent = { channelId: "", text: "" };
let pendingDraft: ReturnType<typeof setTimeout> | undefined;

function sendDraft() {
  clearTimeout(pendingDraft);
  const wait = lastSentAt + DRAFT_INTERVAL_MS - Date.now();
  if (wait > 0) {
    pendingDraft = setTimeout(sendDraft, wait);
    return;
  }

  const channelId = props.channel ? chat.findChannel(props.channel)?.id : "";
  if (!channelId) {
    return;
  }
  emitDraft(channelId, isCommand.value || chat.editing ? "" : text.value);
}

function emitDraft(channelId: string, draft: string) {
  if (channelId === lastSent.channelId && draft === lastSent.text) {
    return;
  }
  lastSentAt = Date.now();
  lastSent = { channelId, text: draft };
  // https://socket.io/docs/v4/emitting-events/#volatile-events
  socket.volatile.emit("typing", { channelId, text: draft });
}

function stopDraft() {
  clearTimeout(pendingDraft);
  if (lastSent.text !== "") {
    emitDraft(lastSent.channelId, "");
  }
}

function leaveChannel() {
  stopDraft();
  chat.stopEditing();
}

watch(() => props.channel, leaveChannel);
onBeforeUnmount(leaveChannel);

watch(activeIndex, async () => {
  await nextTick();
  const el = suggestionList.value?.$el as HTMLElement | undefined;
  el?.querySelector(".suggestion-active")?.scrollIntoView({ block: "nearest" });
});

function moveActive(step: number) {
  const count = suggestions.value.length;
  // wraps around at both ends
  activeIndex.value = (activeIndex.value + step + count) % count;
}

function onKeydown(event: KeyboardEvent) {
  if (chat.editing && event.key === "Escape") {
    event.preventDefault();
    chat.stopEditing();
    return;
  }

  if (showSuggestions.value) {
    const active = suggestions.value[activeIndex.value];
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        moveActive(event.key === "ArrowDown" ? 1 : -1);
        return;
      case "Tab":
        event.preventDefault();
        if (active) {
          pickSuggestion(active.usage);
        }
        return;
      case "Escape":
        event.preventDefault();
        dismissed.value = true;
        return;
      case "Enter":
        if (event.shiftKey || !active) {
          break;
        }
        if (text.value.trim() !== commandName(active.usage)) {
          event.preventDefault();
          pickSuggestion(active.usage);
          return;
        }
        break;
    }
  }

  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void submit();
  }
}

function commandName(usage: string) {
  return usage.split(" ")[0]!;
}

async function submit() {
  if (!canSend.value) {
    return;
  }
  if (chat.editing) {
    await saveEdit(chat.editing);
    return;
  }
  const value = text.value.trim();
  text.value = "";

  if (!value.startsWith("/")) {
    try {
      await chat.sendMessage(props.channel!, value);
    } catch (error) {
      if (text.value === "") {
        text.value = value;
      }
      throw error;
    }
    return;
  }

  const result = await chat.runCommand(value, props.channel);
  if (result.showMembers) {
    emit("showMembers");
  }
  if (result.navigateTo) {
    await router.push(result.navigateTo);
  }
}

async function saveEdit(message: Message) {
  saving.value = true;
  try {
    await chat.editMessage(message, text.value.trim());
  } finally {
    saving.value = false;
  }
  if (chat.editing?.id === message.id) {
    chat.stopEditing();
  }
}
</script>

<style scoped>
.suggestions {
  background: #2f3572;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.edit-banner {
  padding: var(--space-xs) var(--space-xs) var(--space-xs) var(--space-md);
  background: #2f3572;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-left: 3px solid #c9cdff;
  border-radius: var(--radius-lg);
}

.edit-banner-text {
  opacity: 0.7;
}

.suggestion-items {
  max-height: 240px;
  overflow-y: auto;
}

.suggestion-active {
  background: #505ba3;
  color: #ffffff;
}

.suggestion-hint {
  padding: var(--space-xs) var(--space-md);
  font-size: 0.75rem;
  opacity: 0.7;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

kbd {
  display: inline-block;
  min-width: 18px;
  margin: 0 2px;
  padding: 0 var(--space-xs);
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: var(--radius-sm);
  font-family: inherit;
  font-size: 0.7rem;
  text-align: center;
}

.command-input :deep(.q-field__control) {
  background: rgba(255, 255, 255, 0.06);
}

.command-input :deep(textarea) {
  font-size: 16px;
  max-height: 120px;
}
</style>

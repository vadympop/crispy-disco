<template>
  <!-- An announcement from the server (kick votes, bans, ...): no avatar,
       no reactions, nothing to edit or delete -->
  <div class="q-px-md q-py-xs">
    <div class="general-message row no-wrap items-center">
      <q-icon name="campaign" size="18px" class="general-icon q-mr-sm" />
      <div class="col general-text">
        <template v-for="(part, i) in parts" :key="i">
          <span
            v-if="part.startsWith('@')"
            class="mention cursor-pointer"
            :class="{ 'mention-me': part === `@${auth.nickname}` }"
            title="Copy nickname"
            @click="copyNickname(part)"
            >{{ part }}</span
          >
          <template v-else>{{ part }}</template>
        </template>
      </div>
      <span class="text-caption general-time q-ml-sm">{{ time }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { date } from "quasar";
import { useAuthStore } from "@/stores/auth-store";
import type { Message } from "@/types/api";
import { copyNickname, splitMentions } from "@/lib/mentions";

const props = defineProps<{ message: Message }>();

const auth = useAuthStore();

// the @tags only make clear who is meant, they never notify anyone
const parts = computed(() => splitMentions(props.message.content));

const time = computed(() =>
  props.message.createdAt
    ? date.formatDate(props.message.createdAt, "HH:mm")
    : ""
);
</script>

<style scoped>
.general-message {
  max-width: 800px;
  padding: var(--space-xs) var(--space-sm);
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: var(--radius-sm);
}

.general-text {
  min-width: 0;
  word-break: break-word;
}

.general-icon,
.general-time {
  opacity: 0.6;
}

/* the same look as the tags in MessageItem */
.mention {
  color: #c9cdff;
  font-weight: 600;
}

.mention-me {
  color: #252a5c;
  background: #ffe27a;
  border-radius: var(--radius-sm);
  padding: 0 var(--space-xs);
}
</style>

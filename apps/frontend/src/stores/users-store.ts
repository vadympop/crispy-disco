import { defineStore } from "pinia";
import { ref } from "vue";
import type { PublicProfile, UserStats } from "@/types/api";
import { client } from "@/lib/client";
import type { UserStatus } from "@/lib/status";

export const useUsersStore = defineStore("users", () => {
  const profiles = ref<Record<string, PublicProfile>>({});
  const stats = ref<Record<string, UserStats>>({});

  async function fetchProfile(id: string): Promise<PublicProfile> {
    const result = await client.api.users.show({ params: { id } });
    profiles.value[id] = result.data;
    return result.data;
  }

  async function fetchStats(id: string): Promise<UserStats> {
    const result = await client.api.users.stats({ params: { id } });
    stats.value[id] = result.data;
    return result.data;
  }

  function onStatusChanged(id: string, status: UserStatus) {
    const profile = profiles.value[id];
    if (profile) {
      profile.status = status;
    }
  }

  return { profiles, stats, fetchProfile, fetchStats, onStatusChanged };
});

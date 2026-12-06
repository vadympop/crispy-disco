import { inject } from '@adonisjs/core'
import type { MultipartFile } from '@adonisjs/core/bodyparser'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import Channel from '#models/channel'
import User from '#models/user'
import AvatarService from '#services/avatar_service'
import realtime from '#services/realtime_service'
import type { UserStatus } from '#validators/user'

export type ProfileChanges = Partial<
  Pick<User, 'firstName' | 'lastName' | 'nickname' | 'notifyMentionsOnly'>
>

function channelsOf(userId: string) {
  return db
    .from('channel_members')
    .select('channel_id')
    .where('user_id', userId)
    .where('status', 'member')
}

@inject()
export default class UserService {
  constructor(protected avatarService: AvatarService) {}

  async updateProfile(user: User, changes: ProfileChanges) {
    user.merge(changes)
    await user.save()
  }

  async setStatus(user: User, status: UserStatus) {
    user.status = status
    await user.save()
    await realtime.userStatusChanged(user)
  }

  async setAvatar(user: User, file: MultipartFile) {
    await this.avatarService.store(user.id, file)
    user.avatarUpdatedAt = DateTime.now()
    await user.save()
  }

  async removeAvatar(user: User) {
    await this.avatarService.delete(user.id)
    user.avatarUpdatedAt = null
    await user.save()
  }

  async statsFor(viewer: User, userId: string) {
    const user = await User.findOrFail(userId)

    const sharedChannels = await Channel.query()
      .whereIn('id', channelsOf(viewer.id))
      .whereIn('id', channelsOf(user.id))
      .whereNot('type', 'direct')
      .orderBy('name')

    const row = await db
      .from('messages')
      .where('author_id', user.id)
      .whereNull('deleted_at')
      .whereIn('channel_id', channelsOf(viewer.id))
      .whereIn('channel_id', channelsOf(user.id))
      .count('* as total')
      .first()

    return { messageCount: Number(row?.total ?? 0), sharedChannels }
  }
}

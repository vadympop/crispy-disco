import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { Exception } from '@adonisjs/core/exceptions'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Channel from '#models/channel'
import KickVote from '#models/kick_vote'
import Message from '#models/message'
import User from '#models/user'
import realtime from '#services/realtime_service'

export const CHANNEL_EXPIRY_DAYS = 30
// kick votes from different members that ban a user in a public channel
export const KICKS_TO_BAN = 3

type MemberStatus = 'member' | 'invited' | 'banned'

export default class ChannelService {
  async listFor(user: User) {
    const channels = await user
      .related('channels')
      .query()
      .whereNotPivot('status', 'banned')
      .preload('creator')
    await this.loadDirectMembers(channels)
    return channels
  }

  async startDirect(user: User, partnerId: string) {
    const partner = await User.find(partnerId)
    if (!partner) {
      throw new Exception('That user does not exist', {
        status: 404,
        code: 'E_USER_NOT_FOUND',
      })
    }
    if (partner.id === user.id) {
      throw new Exception("You can't start a chat with yourself", {
        status: 422,
        code: 'E_DIRECT_WITH_SELF',
      })
    }

    const name = directChannelName(user.id, partner.id)
    const { channelId, created } = await db.transaction(async (trx) => {
      const existing = await Channel.query({ client: trx }).where('name', name).forUpdate().first()
      if (existing) {
        return { channelId: existing.id, created: false }
      }

      const channel = await Channel.create(
        {
          name,
          type: 'direct',
          creatorId: user.id,
          lastActivityAt: DateTime.now(),
        },
        { client: trx }
      )
      await channel
        .related('members')
        .attach({ [user.id]: { status: 'member' }, [partner.id]: { status: 'member' } }, trx)
      return { channelId: channel.id, created: true }
    })

    if (created) {
      realtime.joinChannel(user.id, channelId)
      await realtime.channelAdded(partner.id, await this.findOne(partner, channelId))
    }
    return this.findForUser(user, channelId)
  }

  async join(user: User, name: string, isPrivate = false) {
    const { channelId, created, announcement } = await db.transaction(async (trx) => {
      const channel = await Channel.query({ client: trx }).where('name', name).forUpdate().first()

      if (!channel) {
        const newChannel = await Channel.create(
          {
            name,
            type: isPrivate ? 'private' : 'public',
            creatorId: user.id,
            lastActivityAt: DateTime.now(),
          },
          { client: trx }
        )
        await newChannel.related('members').attach({ [user.id]: { status: 'member' } }, trx)
        // nobody else is in a new channel to tell
        return { channelId: newChannel.id, created: true, announcement: null }
      }

      const status = await this.statusOf(user, channel)

      if (status === 'banned') {
        throw new Exception(`You are banned from #${name}`, {
          status: 403,
          code: 'E_CHANNEL_BANNED',
        })
      }

      if (status === 'member') {
        // already in it, nothing changes
        return { channelId: channel.id, created: false, announcement: null }
      }

      if (status === 'invited') {
        await this.setStatus(user, channel, 'member')
      } else {
        if (channel.type === 'private') {
          throw new Exception(`#${name} is private, you need an invite`, {
            status: 403,
            code: 'E_CHANNEL_PRIVATE',
          })
        }
        await channel.related('members').attach({ [user.id]: { status: 'member' } }, trx)
      }

      const message = await this.announce(
        channel,
        user,
        `@${user.nickname} joined the channel`,
        trx
      )
      return { channelId: channel.id, created: false, announcement: message }
    })

    // in the room first, so the joiner gets their own announcement too
    realtime.joinChannel(user.id, channelId)
    if (announcement) {
      await this.broadcast(announcement)
    }
    return { channel: await this.findForUser(user, channelId), created }
  }

  async findOne(user: User, channelId: string) {
    const channel = await user
      .related('channels')
      .query()
      .where('channels.id', channelId)
      .whereNotPivot('status', 'banned')
      .preload('creator')
      .first()

    if (!channel) {
      throw new Exception('That channel does not exist', {
        status: 404,
        code: 'E_CHANNEL_NOT_FOUND',
      })
    }

    await this.loadDirectMembers([channel])
    return channel
  }

  async membersOf(user: User, channelId: string) {
    const channel = await this.findOrFail(channelId)

    if ((await this.statusOf(user, channel)) !== 'member') {
      throw new Exception(`You are not a member of #${channel.name}`, {
        status: 403,
        code: 'E_NOT_A_MEMBER',
      })
    }

    return channel.related('members').query().wherePivot('status', 'member').orderBy('nickname')
  }

  async cancel(user: User, channelId: string) {
    const channel = await this.findOrFail(channelId)
    const status = await this.statusOf(user, channel)

    if (status !== 'member') {
      throw new Exception(`You are not a member of #${channel.name}`, {
        status: 404,
        code: 'E_NOT_A_MEMBER',
      })
    }

    // leaving direct chat deletes it
    if (this.isAdmin(user, channel) || channel.isDirect) {
      await channel.delete()
      realtime.channelDeleted(channel.id)
      return { channelDeleted: true }
    }

    const announcement = await db.transaction(async (trx) => {
      await channel.related('members').detach([user.id], trx)
      return this.announce(channel, user, `@${user.nickname} left the channel`, trx)
    })
    // out of the room first, the ones who stay get the announcement
    realtime.leaveChannel(user.id, channel.id)
    await this.broadcast(announcement)
    return { channelDeleted: false }
  }

  async quit(user: User, channelId: string) {
    const channel = await this.findOrFail(channelId)

    const canDelete =
      this.isAdmin(user, channel) ||
      (channel.isDirect && (await this.statusOf(user, channel)) === 'member')
    if (!canDelete) {
      throw new Exception('Only the admin can close the channel', {
        status: 403,
        code: 'E_NOT_CHANNEL_ADMIN',
      })
    }

    await channel.delete()
    realtime.channelDeleted(channel.id)
  }

  async decline(user: User, channelId: string) {
    const channel = await this.findOrFail(channelId)
    const status = await this.statusOf(user, channel)

    if (status !== 'invited') {
      throw new Exception(`You have no invite to #${channel.name}`, {
        status: 404,
        code: 'E_NO_INVITE',
      })
    }

    await channel.related('members').detach([user.id])
  }

  /**
   * /invite nickname. In a private channel only the admin can invite, in a
   * public one any member. The admin can also invite a banned user, which
   * lifts the ban and clears the old kick votes.
   */
  async invite(user: User, channelId: string, nickname: string) {
    const { target: invited, ...result } = await db.transaction(async (trx) => {
      const channel = await this.lockOrFail(channelId, trx)
      await this.ensureMember(user, channel)

      if (channel.isDirect) {
        throw new Exception("You can't invite anyone to a direct chat", {
          status: 422,
          code: 'E_DIRECT_CHANNEL',
        })
      }

      const isAdmin = this.isAdmin(user, channel)
      if (channel.type === 'private' && !isAdmin) {
        throw new Exception('Only the admin can invite to a private channel', {
          status: 403,
          code: 'E_NOT_CHANNEL_ADMIN',
        })
      }

      const target = await this.findUserByNickname(nickname, trx)
      const status = await this.statusOf(target, channel)

      if (status === 'member') {
        throw new Exception(`${target.nickname} is already in #${channel.name}`, {
          status: 409,
          code: 'E_ALREADY_MEMBER',
        })
      }
      if (status === 'invited') {
        throw new Exception(`${target.nickname} is already invited to #${channel.name}`, {
          status: 409,
          code: 'E_ALREADY_INVITED',
        })
      }

      if (status === 'banned') {
        if (!isAdmin) {
          throw new Exception(`${target.nickname} is banned, only the admin can invite them`, {
            status: 403,
            code: 'E_USER_BANNED',
          })
        }
        await this.setStatus(target, channel, 'invited')
        // start from zero, so 3 new votes are needed for the next ban
        await KickVote.query({ client: trx })
          .where('channel_id', channel.id)
          .where('target_id', target.id)
          .delete()
        return { target, status: 'invited' as const, unbanned: true }
      }

      await channel.related('members').attach({ [target.id]: { status: 'invited' } }, trx)
      return { target, status: 'invited' as const, unbanned: false }
    })

    await realtime.channelInvited(invited.id, await this.findOne(invited, channelId))
    return result
  }

  /**
   * /revoke nickname: the admin of a private channel removes a member or
   * takes back an invite
   */
  async revoke(user: User, channelId: string, nickname: string) {
    const { targetId, announcement } = await db.transaction(async (trx) => {
      const channel = await this.lockOrFail(channelId, trx)

      if (channel.type !== 'private') {
        throw new Exception('/revoke works only in private channels, use /kick', {
          status: 422,
          code: 'E_NOT_PRIVATE_CHANNEL',
        })
      }
      if (!this.isAdmin(user, channel)) {
        throw new Exception('Only the admin can revoke access', {
          status: 403,
          code: 'E_NOT_CHANNEL_ADMIN',
        })
      }

      const target = await this.findUserByNickname(nickname, trx)
      if (target.id === user.id) {
        throw new Exception("You can't revoke yourself, use /quit", {
          status: 422,
          code: 'E_TARGET_SELF',
        })
      }

      const status = await this.statusOf(target, channel)
      if (status !== 'member' && status !== 'invited') {
        throw new Exception(`${target.nickname} is not in #${channel.name}`, {
          status: 404,
          code: 'E_NOT_A_MEMBER',
        })
      }

      await channel.related('members').detach([target.id], trx)
      // an invite that was never accepted is not a member leaving
      const message =
        status === 'member'
          ? await this.announce(
              channel,
              user,
              `@${user.nickname} removed @${target.nickname} from the channel`,
              trx
            )
          : null
      return { targetId: target.id, announcement: message }
    })

    realtime.channelRemoved(targetId, channelId, 'revoked')
    if (announcement) {
      await this.broadcast(announcement)
    }
  }

  /**
   * /kick nickname in a public channel. A kick from the admin bans the user
   * right away. A kick from a member is a vote, and the user is banned once
   * KICKS_TO_BAN different members voted. The banned row stays, so /join
   * keeps refusing them until the admin invites them again.
   */
  async kick(user: User, channelId: string, nickname: string) {
    const { targetId, announcement, ...result } = await db.transaction(async (trx) => {
      const channel = await this.lockOrFail(channelId, trx)

      if (channel.type !== 'public') {
        throw new Exception('/kick works only in public channels, use /revoke', {
          status: 422,
          code: 'E_NOT_PUBLIC_CHANNEL',
        })
      }
      await this.ensureMember(user, channel)

      const target = await this.findUserByNickname(nickname, trx)
      if (target.id === user.id) {
        throw new Exception("You can't kick yourself, use /cancel", {
          status: 422,
          code: 'E_TARGET_SELF',
        })
      }
      if (this.isAdmin(target, channel)) {
        throw new Exception("You can't kick the admin", {
          status: 403,
          code: 'E_TARGET_ADMIN',
        })
      }
      if ((await this.statusOf(target, channel)) !== 'member') {
        throw new Exception(`${target.nickname} is not in #${channel.name}`, {
          status: 404,
          code: 'E_NOT_A_MEMBER',
        })
      }

      if (this.isAdmin(user, channel)) {
        await this.setStatus(target, channel, 'banned')
        const message = await this.announce(
          channel,
          user,
          `@${user.nickname} (admin) banned @${target.nickname}`,
          trx
        )
        return {
          targetId: target.id,
          announcement: message,
          banned: true,
          votes: await this.countKickVotes(channel, target, trx),
          required: KICKS_TO_BAN,
        }
      }

      const alreadyVoted = await KickVote.query({ client: trx })
        .where('channel_id', channel.id)
        .where('target_id', target.id)
        .where('voter_id', user.id)
        .first()
      if (alreadyVoted) {
        throw new Exception(`You already voted to kick ${target.nickname}`, {
          status: 409,
          code: 'E_ALREADY_VOTED',
        })
      }

      await KickVote.create(
        { channelId: channel.id, targetId: target.id, voterId: user.id },
        { client: trx }
      )

      const votes = await this.countKickVotes(channel, target, trx)
      const banned = votes >= KICKS_TO_BAN
      if (banned) {
        await this.setStatus(target, channel, 'banned')
      }

      const tally = `votes: ${votes}/${KICKS_TO_BAN}`
      const message = await this.announce(
        channel,
        user,
        banned
          ? `@${target.nickname} was banned by vote, ${tally}`
          : `@${user.nickname} decided to kick @${target.nickname}, ${tally}`,
        trx
      )

      return { targetId: target.id, announcement: message, banned, votes, required: KICKS_TO_BAN }
    })

    // before the ban takes the target out of the room, so they see why
    await this.broadcast(announcement)
    if (result.banned) {
      realtime.channelRemoved(targetId, channelId, 'banned')
    }
    return result
  }

  /**
   * Writes a general message (an announcement) into the channel. It is
   * activity like any message, but has no mentions to save: the @tags only
   * make clear who is meant. The caller sends it out after the commit.
   */
  private async announce(
    channel: Channel,
    author: User,
    content: string,
    trx: TransactionClientContract
  ) {
    const message = await Message.create(
      { channelId: channel.id, authorId: author.id, type: 'general', content },
      { client: trx }
    )
    // the channel may have been loaded outside the transaction
    channel.useTransaction(trx)
    await this.touch(channel)
    return message
  }

  // Sends an announcement to the channel room, once it is committed
  private async broadcast(message: Message) {
    await message.load('author')
    await realtime.messageNew(message)
  }

  async touch(channel: Channel) {
    channel.lastActivityAt = DateTime.now()
    await channel.save()
  }

  async deleteInactive(days = CHANNEL_EXPIRY_DAYS) {
    const cutoff = DateTime.now().minus({ days }).toJSDate()

    const expired = await Channel.query()
      .select('id', 'name')
      .where((query) => {
        query
          .where('last_activity_at', '<', cutoff)
          .orWhere((q) => q.whereNull('last_activity_at').where('created_at', '<', cutoff))
      })

    if (expired.length === 0) {
      return []
    }

    await Channel.query()
      .whereIn(
        'id',
        expired.map((channel) => channel.id)
      )
      .delete()

    for (const channel of expired) {
      realtime.channelDeleted(channel.id)
    }
    return expired.map((channel) => channel.name)
  }

  isAdmin(user: User, channel: Channel) {
    return channel.creatorId === user.id
  }

  async findOrFail(channelId: string) {
    const channel = await Channel.find(channelId)
    if (!channel) {
      throw new Exception('That channel does not exist', {
        status: 404,
        code: 'E_CHANNEL_NOT_FOUND',
      })
    }
    return channel
  }

  // Locks the channel row until the transaction ends, so two moderation
  // commands on the same channel can't interleave
  private async lockOrFail(channelId: string, trx: TransactionClientContract) {
    const channel = await Channel.query({ client: trx }).where('id', channelId).forUpdate().first()
    if (!channel) {
      throw new Exception('That channel does not exist', {
        status: 404,
        code: 'E_CHANNEL_NOT_FOUND',
      })
    }
    return channel
  }

  async ensureMember(user: User, channel: Channel) {
    if ((await this.statusOf(user, channel)) !== 'member') {
      throw new Exception(`You are not a member of #${channel.name}`, {
        status: 403,
        code: 'E_NOT_A_MEMBER',
      })
    }
  }

  // Commands take the nickname the user typed, the server resolves it
  private async findUserByNickname(nickname: string, trx: TransactionClientContract) {
    const user = await User.query({ client: trx }).where('nickname', nickname).first()
    if (!user) {
      throw new Exception(`There is no user called ${nickname}`, {
        status: 404,
        code: 'E_USER_NOT_FOUND',
      })
    }
    return user
  }

  private async countKickVotes(channel: Channel, target: User, trx: TransactionClientContract) {
    const rows = await KickVote.query({ client: trx })
      .where('channel_id', channel.id)
      .where('target_id', target.id)
      .count('* as total')
    // PostgreSQL returns the count as a string
    return Number(rows[0]?.$extras.total ?? 0)
  }

  private async findForUser(user: User, channelId: string) {
    const channel = await user
      .related('channels')
      .query()
      .where('channels.id', channelId)
      .preload('creator')
      .firstOrFail()
    await this.loadDirectMembers([channel])
    return channel
  }

  // The frontend needs the other person of a direct chat. Only direct chats
  // get their members loaded, since a public channel can have many.
  private async loadDirectMembers(channels: Channel[]) {
    for (const channel of channels) {
      if (channel.isDirect) {
        await channel.load('members')
      }
    }
  }

  private async statusOf(user: User, channel: Channel): Promise<MemberStatus | null> {
    const row = await channel.related('members').pivotQuery().where('user_id', user.id).first()
    return row ? (row.status as MemberStatus) : null
  }

  private async setStatus(user: User, channel: Channel, status: MemberStatus) {
    await channel
      .related('members')
      .pivotQuery()
      .where('user_id', user.id)
      .update({ status, updated_at: new Date() })
  }
}

// Both users get the same name, so the unique index prevents a second chat
// between them. It is longer than /join allows (30), so it never clashes
// with a normal channel.
function directChannelName(userId: string, otherId: string) {
  const ids = [userId, otherId].sort().join(':')
  return `dm-${createHash('sha1').update(ids).digest('hex')}`
}

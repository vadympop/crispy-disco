import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import Channel from '#models/channel'
import Message from '#models/message'
import User from '#models/user'

function unique(base: string) {
  return `${base}_${Math.random().toString(36).slice(2, 8)}`
}

async function createUser(base: string) {
  const nickname = unique(base)
  return User.create({ nickname, email: `${nickname}@example.com`, password: 'secret123' })
}

async function createChannel(admin: User, members: User[] = []) {
  const channel = await Channel.create({
    name: unique('chan'),
    type: 'public',
    creatorId: admin.id,
    lastActivityAt: DateTime.now().minus({ days: 1 }),
  })
  const rows = Object.fromEntries(
    [admin, ...members].map((user) => [user.id, { status: 'member' }])
  )
  await channel.related('members').attach(rows)
  return channel
}

async function announcementsIn(channel: Channel) {
  const messages = await Message.query().where('channel_id', channel.id).where('type', 'general')
  return messages.map((message) => message.content)
}

async function statusOf(user: User, channel: Channel) {
  const row = await db
    .from('channel_members')
    .where('channel_id', channel.id)
    .where('user_id', user.id)
    .first()
  return row?.status
}

test.group('Channels / kick announcements', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())

  test('a kick vote is announced with both tags and the tally', async ({ client, assert }) => {
    const admin = await createUser('admin')
    const alice = await createUser('alice')
    const bob = await createUser('bob')
    const channel = await createChannel(admin, [alice, bob])

    const response = await client
      .post(`/api/v1/channels/${channel.id}/kick`)
      .json({ nickname: bob.nickname })
      .loginAs(alice)

    response.assertStatus(200)
    response.assertBodyContains({ data: { banned: false, votes: 1, required: 3 } })
    assert.deepEqual(await announcementsIn(channel), [
      `@${alice.nickname} decided to kick @${bob.nickname}, votes: 1/3`,
    ])

    // the history sends it with its type, so the chat can show it differently
    const history = await client.get(`/api/v1/channels/${channel.id}/messages`).loginAs(admin)
    history.assertBodyContains({
      data: { messages: [{ type: 'general', author: { id: alice.id } }] },
    })
  })

  test('an announcement is channel activity', async ({ client, assert }) => {
    const admin = await createUser('admin')
    const alice = await createUser('alice')
    const bob = await createUser('bob')
    const channel = await createChannel(admin, [alice, bob])
    const before = channel.lastActivityAt!

    await client
      .post(`/api/v1/channels/${channel.id}/kick`)
      .json({ nickname: bob.nickname })
      .loginAs(alice)

    await channel.refresh()
    assert.isTrue(channel.lastActivityAt! > before)
  })

  test('the third vote bans the user and says so', async ({ client, assert }) => {
    const admin = await createUser('admin')
    const voters = [await createUser('alice'), await createUser('bob'), await createUser('carol')]
    const target = await createUser('dave')
    const channel = await createChannel(admin, [...voters, target])

    for (const voter of voters) {
      await client
        .post(`/api/v1/channels/${channel.id}/kick`)
        .json({ nickname: target.nickname })
        .loginAs(voter)
    }

    assert.equal(await statusOf(target, channel), 'banned')
    // the votes can land in the same millisecond, so the order is not checked
    assert.sameMembers(await announcementsIn(channel), [
      `@${voters[0]!.nickname} decided to kick @${target.nickname}, votes: 1/3`,
      `@${voters[1]!.nickname} decided to kick @${target.nickname}, votes: 2/3`,
      `@${target.nickname} was banned by vote, votes: 3/3`,
    ])
  })

  test('an admin kick is an immediate ban', async ({ client, assert }) => {
    const admin = await createUser('admin')
    const bob = await createUser('bob')
    const channel = await createChannel(admin, [bob])

    const response = await client
      .post(`/api/v1/channels/${channel.id}/kick`)
      .json({ nickname: bob.nickname })
      .loginAs(admin)

    response.assertStatus(200)
    response.assertBodyContains({ data: { banned: true } })
    assert.equal(await statusOf(bob, channel), 'banned')
    assert.deepEqual(await announcementsIn(channel), [
      `@${admin.nickname} (admin) banned @${bob.nickname}`,
    ])
  })

  test('voting twice is refused and announced once', async ({ client, assert }) => {
    const admin = await createUser('admin')
    const alice = await createUser('alice')
    const bob = await createUser('bob')
    const channel = await createChannel(admin, [alice, bob])
    const url = `/api/v1/channels/${channel.id}/kick`

    await client.post(url).json({ nickname: bob.nickname }).loginAs(alice)
    const again = await client.post(url).json({ nickname: bob.nickname }).loginAs(alice)

    again.assertStatus(409)
    assert.lengthOf(await announcementsIn(channel), 1)
  })

  test('nobody can edit, delete or react to an announcement', async ({ client }) => {
    const admin = await createUser('admin')
    const alice = await createUser('alice')
    const bob = await createUser('bob')
    const channel = await createChannel(admin, [alice, bob])
    await client
      .post(`/api/v1/channels/${channel.id}/kick`)
      .json({ nickname: bob.nickname })
      .loginAs(alice)
    const announcement = await Message.query()
      .where('channel_id', channel.id)
      .where('type', 'general')
      .firstOrFail()
    const url = `/api/v1/channels/${channel.id}/messages/${announcement.id}`

    // alice is its author, the admin may delete any message
    const edit = await client.patch(url).json({ content: 'changed' }).loginAs(alice)
    edit.assertStatus(404)
    const remove = await client.delete(url).loginAs(admin)
    remove.assertStatus(404)
    const react = await client.put(`${url}/reactions/heart`).loginAs(bob)
    react.assertStatus(404)
  })
})

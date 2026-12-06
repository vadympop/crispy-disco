import { BaseSeeder } from '@adonisjs/lucid/seeders'
import { DateTime } from 'luxon'
import { createHash } from 'node:crypto'
import User from '#models/user'
import Channel from '#models/channel'
import Message from '#models/message'
import MessageReaction from '#models/message_reaction'
import KickVote from '#models/kick_vote'
import type { Reaction } from '#validators/message'

/**
 * Demo data for preview screenshots: a handful of users, public, private and
 * direct channels, two weeks of history (enough for the infinite scroll),
 * mentions, replies, reactions, an edited and a deleted message and the
 * server announcements. Run it on an empty database:
 *   node ace migration:fresh --seed
 * Every user logs in with the password "password123", the main one is
 * alice@example.com.
 * https://docs.adonisjs.com/guides/database/seeders
 */
export default class extends BaseSeeder {
  static environment = ['development']

  private users: Record<string, User> = {}
  private now = DateTime.now().startOf('minute')

  async run() {
    await this.createUsers()
    const u = this.users

    // ---- channels ------------------------------------------------------
    const general = await this.channel('general', 'public', u.bob, [
      u.alice,
      u.carol,
      u.dave,
      u.frank,
      u.grace,
      u.heidi,
      u.eve,
    ])
    const frontend = await this.channel('frontend', 'public', u.alice, [u.bob, u.dave, u.heidi])
    const random = await this.channel('random', 'public', u.carol, [
      u.alice,
      u.grace,
      u.frank,
      u.eve,
    ])
    const team = await this.channel('project-team', 'private', u.alice, [u.bob, u.carol])
    const exam = await this.channel('exam-prep', 'private', u.dave, [u.grace, u.eve])
    const music = await this.channel('music', 'public', u.heidi, [u.frank, u.grace])

    // invitations show up highlighted at the top of the sidebar
    await this.member(exam, u.alice, 'invited')
    await this.member(music, u.alice, 'invited')

    // a member banned by vote, so /list and the announcements have a story
    await this.member(random, u.mallory, 'banned')

    const dmBob = await this.direct(u.alice, u.bob)
    const dmCarol = await this.direct(u.alice, u.carol)

    // ---- history -------------------------------------------------------
    await this.fillGeneral(general)
    await this.fillFrontend(frontend)
    await this.fillRandom(random)
    await this.fillTeam(team)
    await this.fillExam(exam)
    await this.fillMusic(music)

    await this.conversation(dmBob, 95, [
      [u.bob, 'hey, do you have a minute later today?'],
      [u.alice, 'sure, after 4 works for me'],
      [u.bob, 'great, I want to go through the infinite scroll PR together'],
      [u.alice, "ok, I'll pull it before we call"],
      [u.bob, 'thanks 🙏'],
    ])
    await this.conversation(dmCarol, 300, [
      [u.carol, 'did you push the migration for message types?'],
      [u.alice, 'yes, it is on features/message-manipulation'],
      [u.carol, "perfect, I'll rebase on it tonight"],
    ])
  }

  // ---- users -----------------------------------------------------------

  private async createUsers() {
    const people: [string, string, string, 'online' | 'dnd' | 'offline'][] = [
      ['alice', 'Alice', 'Adams', 'online'],
      ['bob', 'Bob', 'Brown', 'online'],
      ['carol', 'Carol', 'Clark', 'dnd'],
      ['dave', 'Dave', 'Davis', 'online'],
      ['frank', 'Frank', 'Fisher', 'offline'],
      ['grace', 'Grace', 'Green', 'online'],
      ['heidi', 'Heidi', 'Hall', 'offline'],
      ['eve', 'Eve', 'Evans', 'dnd'],
      ['mallory', 'Mallory', 'Moore', 'offline'],
    ]
    for (const [nickname, firstName, lastName, status] of people) {
      this.users[nickname] = await User.create({
        nickname,
        firstName,
        lastName,
        status,
        email: `${nickname}@example.com`,
        password: 'password123',
        notifyMentionsOnly: false,
      })
    }
  }

  // ---- channels --------------------------------------------------------

  private async channel(name: string, type: 'public' | 'private', creator: User, members: User[]) {
    const channel = await Channel.create({ name, type, creatorId: creator.id })
    await this.member(channel, creator)
    for (const user of members) {
      await this.member(channel, user)
    }
    return channel
  }

  private async member(
    channel: Channel,
    user: User,
    status: 'member' | 'invited' | 'banned' = 'member'
  ) {
    await channel.related('members').attach({ [user.id]: { status } })
  }

  // same naming as ChannelService, so /join can find the chat again
  private async direct(user: User, other: User) {
    const ids = [user.id, other.id].sort().join(':')
    const name = `dm-${createHash('sha1').update(ids).digest('hex')}`
    const channel = await Channel.create({ name, type: 'direct', creatorId: user.id })
    await this.member(channel, user)
    await this.member(channel, other)
    return channel
  }

  // ---- messages --------------------------------------------------------

  /**
   * Writes a message `minutesAgo` minutes before now, saves its @mentions and
   * moves the channel's last activity forward.
   */
  private async post(
    channel: Channel,
    author: User,
    content: string,
    minutesAgo: number,
    extra: Partial<Pick<Message, 'type' | 'parentMessageId' | 'editedAt' | 'deletedAt'>> = {}
  ) {
    const createdAt = this.now.minus({ minutes: minutesAgo })
    const message = await Message.create({
      channelId: channel.id,
      authorId: author.id,
      content,
      type: 'simple',
      createdAt,
      ...extra,
    })

    if (message.type === 'simple') {
      const mentioned = [...content.matchAll(/@([a-zA-Z0-9_.-]+)/g)]
        .map((match) => this.users[match[1]])
        .filter((user) => user !== undefined)
      if (mentioned.length > 0) {
        await message.related('mentions').attach(mentioned.map((user) => user.id))
      }
    }

    if (!channel.lastActivityAt || channel.lastActivityAt < createdAt) {
      channel.lastActivityAt = createdAt
      await channel.save()
    }
    return message
  }

  private async announce(channel: Channel, author: User, content: string, minutesAgo: number) {
    return this.post(channel, author, content, minutesAgo, { type: 'general' })
  }

  // Lines one or two minutes apart, the last one `endMinutesAgo` before now
  private async conversation(channel: Channel, endMinutesAgo: number, lines: [User, string][]) {
    const messages: Message[] = []
    let minutesAgo = endMinutesAgo + lines.length * 2
    for (const [author, content] of lines) {
      messages.push(await this.post(channel, author, content, minutesAgo))
      minutesAgo -= 2
    }
    return messages
  }

  private async react(message: Message, reaction: Reaction, users: User[]) {
    for (const user of users) {
      await MessageReaction.create({ messageId: message.id, userId: user.id, reaction })
    }
  }

  // ---- channel contents ------------------------------------------------

  private async fillGeneral(channel: Channel) {
    const u = this.users
    const people = [u.bob, u.carol, u.dave, u.frank, u.grace, u.heidi, u.eve, u.alice]

    // older history over the past two weeks, so scrolling up keeps loading pages
    const older = [
      'good morning everyone ☀️',
      'is the lecture today in the big hall or online?',
      'online, the link is on the course page',
      'anyone else getting a 500 from the faculty wifi login?',
      'works for me now, try forgetting the network',
      'the lab deadline moved to Friday btw',
      'nice, that gives us the weekend',
      'who is going to the hackathon next month?',
      'me! still looking for one more person for the team',
      'I could join if it is not during the exam week',
      'lunch at the canteen at 12?',
      'count me in, they have pizza today',
      'does anybody have notes from Tuesday? I missed the second half',
      'I uploaded mine to the shared drive',
      'thank you, life saver',
      'reminder: the project checkpoint is on Thursday',
      'we should probably test the PWA build before that',
      'the service worker caches everything aggressively, careful with that',
      'hard refresh fixes it, or unregister it in devtools',
      'has anyone tried the new Quasar release?',
      'yes, the upgrade was painless for us',
      'coffee machine on the second floor is fixed 🎉',
      'finally',
      'what time does the library close on weekends?',
      '6pm on Saturday, closed on Sunday',
      'ok, I will go tomorrow then',
      'can someone explain the difference between DND and offline?',
      'DND still gets messages, just no notifications. offline gets nothing until you are back',
      'makes sense, thanks',
      'is anyone using PostgreSQL locally or everyone on SQLite?',
      'SQLite for dev, Postgres on the server',
      'same here',
    ]
    // three rounds with different authors, more than two pages (50 each)
    let minutesAgo = 14 * 24 * 60
    for (let round = 0; round < 3; round++) {
      for (const [index, content] of older.entries()) {
        const author = people[(index + round * 3) % people.length]
        await this.post(channel, author, content, minutesAgo)
        minutesAgo -= 37 + ((index * 53) % 150)
      }
    }

    await this.announce(channel, u.eve, '@eve joined the channel', 26 * 60)

    // today: the conversation the screenshot will show
    const welcome = await this.post(
      channel,
      u.bob,
      'Welcome @eve! 👋 This is the place for anything course related',
      26 * 60 - 2
    )
    await this.react(welcome, 'heart', [u.eve, u.dave, u.alice])
    await this.post(channel, u.eve, 'thanks! happy to be here', 26 * 60 - 4)

    const question = await this.post(
      channel,
      u.dave,
      'quick poll: should the typing indicator show the draft live or only on click?',
      62
    )
    await this.post(channel, u.carol, 'only on click, otherwise it is a bit creepy 😅', 60)
    const answer = await this.post(
      channel,
      u.alice,
      'the assignment says on click, so we go with that',
      58,
      { parentMessageId: question.id }
    )
    await this.react(answer, 'thumbs_up', [u.dave, u.carol, u.bob])
    await this.post(channel, u.grace, 'agreed', 57)

    await this.post(channel, u.frank, 'oops, wrong channel', 45, {
      deletedAt: this.now.minus({ minutes: 44 }),
    })

    await this.post(channel, u.heidi, '@alice can you share the link to the API docs again?', 31)
    await this.post(channel, u.alice, 'sure, it is in the README under "Routes"', 30, {
      editedAt: this.now.minus({ minutes: 29 }),
    })
    const funny = await this.post(channel, u.grace, 'my code works and I have no idea why 😂', 18)
    await this.react(funny, 'laugh', [u.alice, u.bob, u.frank, u.eve])
    await this.react(funny, 'wow', [u.heidi])
    await this.post(channel, u.bob, 'that is the best kind of working', 17)
    await this.post(channel, u.dave, '@alice @bob are you two presenting the demo on Thursday?', 6)
    await this.post(channel, u.bob, 'yes, we are polishing it right now', 4)
  }

  private async fillFrontend(channel: Channel) {
    const u = this.users
    const messages = await this.conversation(channel, 140, [
      [u.heidi, 'should the channel drawer be overlay on mobile or push the content?'],
      [u.dave, 'overlay, there is not enough width for both'],
      [u.alice, 'q-drawer does that by itself below the breakpoint'],
      [u.bob, 'and we keep it pinned open on desktop'],
      [u.heidi, 'nice, less code for us'],
      [u.dave, 'I made the mention highlight a bit softer, check the preview'],
      [u.alice, 'looks much better 👌'],
    ])
    await this.react(messages[5], 'heart', [u.alice, u.bob])
  }

  private async fillRandom(channel: Channel) {
    const u = this.users
    await this.conversation(channel, 3 * 24 * 60, [
      [u.mallory, 'FREE CRYPTO 🚀🚀 click here'],
      [u.mallory, 'FREE CRYPTO 🚀🚀 click here'],
    ])
    await this.announce(channel, u.carol, '@carol decided to kick @mallory, votes: 1/3', 3 * 24 * 60 - 3)
    await this.announce(channel, u.grace, '@grace decided to kick @mallory, votes: 2/3', 3 * 24 * 60 - 4)
    await this.announce(channel, u.alice, '@mallory was banned by vote, votes: 3/3', 3 * 24 * 60 - 5)
    for (const voter of [u.carol, u.grace, u.alice]) {
      await KickVote.create({ channelId: channel.id, targetId: u.mallory.id, voterId: voter.id })
    }

    const cat = await this.conversation(channel, 200, [
      [u.frank, 'my cat just walked over the keyboard and pushed to main'],
      [u.eve, 'promote the cat to senior developer'],
      [u.grace, 'at least the commit message was better than mine'],
      [u.alice, '🐈 ship it'],
    ])
    await this.react(cat[0], 'laugh', [u.eve, u.grace, u.alice, u.carol])
  }

  private async fillTeam(channel: Channel) {
    const u = this.users
    const messages = await this.conversation(channel, 12, [
      [u.alice, 'status update: edit and delete from the command line are done'],
      [u.bob, 'great! I am finishing the notifications, only mentions mode is left'],
      [u.carol, 'kick votes and bans are announced in the channel now'],
      [u.alice, '@carol nice, can you open the PR so I can review it?'],
      [u.carol, 'opening it in 5 min'],
      [u.bob, 'let us do a final run through tomorrow at 10?'],
      [u.alice, 'works for me'],
    ])
    await this.react(messages[2], 'thumbs_up', [u.alice, u.bob])
    await this.react(messages[5], 'thumbs_up', [u.carol])
  }

  private async fillExam(channel: Channel) {
    const u = this.users
    await this.conversation(channel, 400, [
      [u.dave, 'I made a list of topics for the exam'],
      [u.grace, 'thanks, the normal forms part is the scariest one'],
      [u.eve, 'should we invite @alice? she explained BCNF really well last time'],
      [u.dave, 'invited him'],
    ])
  }

  private async fillMusic(channel: Channel) {
    const u = this.users
    await this.conversation(channel, 2 * 24 * 60, [
      [u.heidi, 'what are you all listening to while coding?'],
      [u.frank, 'lofi beats, as is tradition'],
      [u.grace, 'video game soundtracks, no lyrics to distract me'],
    ])
  }
}

import { MessageSchema } from '#database/schema'
import { beforeCreate, belongsTo, column, hasMany, manyToMany } from '@adonisjs/lucid/orm'
import encryption from '@adonisjs/core/services/encryption'
import User from '#models/user'
import Channel from '#models/channel'
import MessageReaction from '#models/message_reaction'
import type { BelongsTo, HasMany, ManyToMany } from '@adonisjs/lucid/types/relations'
import { randomUUID } from 'node:crypto'

/**
 * simple: written by a user. general: an announcement written by the server
 * (kick votes, bans, ...), which can't be edited, deleted or reacted to.
 */
export type MessageType = 'simple' | 'general'

export default class Message extends MessageSchema {
  static selfAssignPrimaryKey = true

  // the generated schema only knows it is a string
  @column()
  declare type: MessageType

  /**
   * The text is stored encrypted with APP_KEY (AES-256-GCM, config/encryption.ts),
   * so the database alone does not reveal messages. The model always holds the
   * plain text. A value that can't be decrypted (wrong key, edited row) reads as ''.
   * https://docs.adonisjs.com/guides/security/encryption
   */
  @column({
    prepare: (value: string) => encryption.encrypt(value),
    consume: (value: string) => encryption.decrypt<string>(value) ?? '',
  })
  declare content: string

  @beforeCreate()
  static assignUuid(message: Message) {
    message.id = randomUUID()
  }

  @belongsTo(() => User, {
    foreignKey: 'authorId',
  })
  declare author: BelongsTo<typeof User>

  @belongsTo(() => Channel, {
    foreignKey: 'channelId',
  })
  declare channel: BelongsTo<typeof Channel>

  @belongsTo(() => Message, {
    foreignKey: 'parentMessageId',
  })
  declare parent: BelongsTo<typeof Message>

  /**
   * Users mentioned with @nickname in this message
   */
  @manyToMany(() => User, {
    pivotTable: 'message_mentions',
  })
  declare mentions: ManyToMany<typeof User>

  /**
   * Reactions from the fixed list, one row per user and reaction
   */
  @hasMany(() => MessageReaction)
  declare reactions: HasMany<typeof MessageReaction>
}

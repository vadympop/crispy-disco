import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What kind of message it is, which also decides how the chat shows it:
 * - simple: written by a user
 * - general: an announcement written by the server (kick votes, bans, ...)
 * The existing messages were all written by users, so they become simple.
 */
export default class extends BaseSchema {
  protected tableName = 'messages'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.enu('type', ['simple', 'general']).notNullable().defaultTo('simple')
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('type')
    })
  }
}

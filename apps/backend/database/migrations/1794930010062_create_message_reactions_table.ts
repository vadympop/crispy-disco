import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'message_reactions'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.uuid('id').primary()
      table
        .uuid('message_id')
        .notNullable()
        .references('id')
        .inTable('messages')
        .onDelete('CASCADE')
      table.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE')

      table.string('reaction', 32).notNullable()

      table.timestamp('created_at')

      table.unique(['message_id', 'user_id', 'reaction'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}

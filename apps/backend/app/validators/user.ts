import vine from '@vinejs/vine'

/**
 * Shared rules for email, password and nickname.
 */
const email = () => vine.string().email().maxLength(254)
const password = () => vine.string().minLength(8).maxLength(32)

export const nickname = () =>
  vine
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.-]{3,30}$/)

/**
 * Validator to use when performing self-signup
 */
export const signupValidator = vine.create({
  firstName: vine.string().nullable(),
  lastName: vine.string().nullable(),
  nickname: nickname().unique({ table: 'users', column: 'nickname' }),
  email: email().unique({ table: 'users', column: 'email' }),
  password: password(),
  passwordConfirmation: password().sameAs('password'),
})

/**
 * Validator to use before validating user credentials
 * during login
 */
export const loginValidator = vine.create({
  email: email(),
  password: vine.string(),
})

// https://docs.adonisjs.com/guides/basics/validation#passing-metadata-to-the-validator
export const updateProfileValidator = vine.withMetaData<{ userId: string }>().create({
  firstName: vine.string().trim().maxLength(50).nullable().optional(),
  lastName: vine.string().trim().maxLength(50).nullable().optional(),
  nickname: nickname()
    .unique({
      table: 'users',
      column: 'nickname',
      filter: (query, _value, field) => {
        query.whereNot('id', field.meta.userId)
      },
    })
    .optional(),
  notifyMentionsOnly: vine.boolean().optional(),
})

export const USER_STATUSES = ['online', 'dnd', 'offline'] as const
export type UserStatus = (typeof USER_STATUSES)[number]

/**
 * Validator for PUT /account/status
 */
export const updateStatusValidator = vine.create({
  status: vine.enum(USER_STATUSES),
})

// https://docs.adonisjs.com/guides/basics/file-uploads#validating-files
export const updateAvatarValidator = vine.create({
  avatar: vine.file({ size: '2mb', extnames: ['jpg', 'jpeg'] }),
})

# crispy-disco

An IRC/Slack-style text chat built as a Progressive Web App. It is a semester
project by Vadym Popovych and Oleksii Rusaniuk.

## Documentation

The project documentation, with the data model, design decisions and
screenshots, is in [`docs/documentation.pdf`](./docs/documentation.pdf).

## Stack

- **Frontend:** Quasar 2, Vue 3, Pinia (SPA/PWA), in `apps/frontend`
- **Backend:** AdonisJS 7, Lucid ORM, VineJS, in `apps/backend`
- **Realtime:** socket.io
- **Database:** PostgreSQL (SQLite for local development)

It is a pnpm + Turborepo monorepo and needs Node >= 24.

## Getting started

```sh
pnpm install

cd apps/backend
cp .env.example .env
node ace generate:key
node ace migration:run
node ace db:seed        # optional: demo users, channels and history
cd ../..

pnpm dev
```

The API runs on <http://localhost:3333>. Quasar prints the frontend URL when it
starts.

## Scripts

Run these from the repo root:

| Command          | What it does                                   |
| ---------------- | ---------------------------------------------- |
| `pnpm dev`       | Start the backend and frontend in watch mode   |
| `pnpm build`     | Build both apps                                |
| `pnpm lint`      | Lint both apps                                 |
| `pnpm typecheck` | Type-check both apps                           |
| `pnpm test`      | Run the backend tests                          |
| `pnpm codegen`   | Regenerate the API types used by the frontend  |

To build the PWA, run `pnpm exec quasar build -m pwa` in `apps/frontend`.

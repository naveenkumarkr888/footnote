# CLAUDE.md

Instructions for AI coding assistants (and people) working in this repository.

## What this is

Footnote: people upload documents, ask questions, and get answers that cite the exact passages they came from. A TypeScript monorepo (npm workspaces):

- `apps/api`: Express 5 API and ingestion worker. One image; `PROCESS_ROLE` = `api`, `worker` or `all`.
- `apps/web`: Next.js 16 (App Router, Turbopack, Tailwind 4). The browser only talks to the web app; it reaches the API through the same-origin streaming proxy at `/api` (`apps/web/src/app/api/[...path]/route.ts`).
- `packages/shared`: DTOs, zod schemas and error codes used by both apps (TypeScript source, bundled into each).

Postgres with pgvector holds everything: users and sessions, files (bytea), chunks with embeddings and full-text vectors, the job queue, and chats.

## Commands

| Task                                                                              | Command                                                                                  |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Database (Postgres + pgvector on localhost:5433)                                  | `npm run db:up`                                                                          |
| API on :4000 and web on :3000, with reload                                        | `npm run dev`                                                                            |
| All tests (integration tests need `db:up`; they use the `footnote_test` database) | `npm test`                                                                               |
| Checks CI runs                                                                    | `npm run format:check && npm run lint && npm run typecheck && npm test && npm run build` |
| New migration after editing `apps/api/src/db/schema.ts`                           | `npm run db:generate -w @footnote/api`                                                   |
| Everything in containers                                                          | `docker compose up --build`                                                              |

## Rules

1. **No secrets in the repo.** `.env` is gitignored. New settings go in `apps/api/src/config.ts` (validated at boot) and `.env.example`.
2. **Tenant isolation.** Request handlers that touch user data run inside `withTenant(db, userId, tx => ...)`, which switches to the `footnote_tenant` role so Postgres row-level security applies, and they still filter by `user_id` explicitly. RLS is the backstop, not the only check. The worker runs as the table owner and must only act on the rows named in its job.
3. **Grounded answers.** Don't loosen `verifyAnswer`, the reranker abstain gate or the citation rules in the answer prompt without updating `test/unit/answering.test.ts` and `test/integration/chat.test.ts`. Saying "not found" beats guessing.
4. **Document text is untrusted.** Keep it inside the `<sources>` envelope with `neutralizeTags`. Never render model or document output as HTML, links or images (see `apps/web/src/components/chat/markdown.tsx`).
5. **Versions and deletes are atomic.** A new version replaces the old one in a single transaction, and the old version's chunks and file are purged. Deleting a document removes everything derived from it in one transaction and redacts answers that used it.
6. **ASCII-only API and shared sources.** `grep -rnP '[^\x00-\x7F]' apps/api/src packages/shared/src` must print nothing. Don't type `\uXXXX` escapes through editing tools: some decode them into the literal (sometimes invisible) character.
7. **Check current docs, not memory.** Next.js 16 ships its docs in `node_modules/next/dist/docs`: middleware is now `proxy.ts`, `params` is a Promise, `next lint` is gone. Check Groq's deprecations page before changing models.
8. **Prove fixes.** A bug fix comes with a test that fails without the fix, and fails for the right reason (read the assertion message, not just the colour).
9. **Commits.** Conventional style (`feat(scope): ...`, `fix(scope): ...`), one logical change each, with format, lint, typecheck and tests passing.

## Where things live

- Ingestion: `apps/api/src/ingestion/` (sniff, parse, PDF layout and tables, chunker, pipeline with the atomic version swap)
- Retrieval: `apps/api/src/retrieval/search.ts` (hybrid search, RRF, rerank, abstain gate)
- Answering: `apps/api/src/chat/` (planner, answer stream, verification, history), prompts in `apps/api/src/ai/prompts.ts`
- Jobs: `apps/api/src/jobs/` (Postgres queue with `SKIP LOCKED`, leases and backoff)
- Web chat state: `apps/web/src/lib/live-turns.ts` (the answer being streamed lives outside React)

## Testing

- Unit tests: chunker, parsers (PDF tables, DOCX, CSV), answer verification, config, passwords.
- Integration tests use a real Postgres, a fake embedder and a scripted LLM (`apps/api/test/helpers/scripted-llm.ts`). They cover auth, tenant isolation including RLS, quotas, versioning, hard delete with redaction, streaming answers, and a client hanging up mid-answer.
- Before a release, run the app end to end: web, API and a mock Groq server, or a real key.

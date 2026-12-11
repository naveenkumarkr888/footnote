# Footnote

Upload your documents and ask questions about them. Every answer cites the passages it came from. When the documents don't contain the answer, Footnote says so instead of guessing. It only reads the latest version of each document, and a deleted document leaves nothing behind.

**Live:** <https://footnote-app.up.railway.app>. Create an account, then upload a document or use the files in [docs/samples](docs/samples).

- [Run it](#run-it)
- [How it works](#how-it-works)
- [How each user need is met](#how-each-user-need-is-met)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What we chose not to build](#what-we-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [AI setup, and one place the AI was wrong](#ai-setup-and-one-place-the-ai-was-wrong)

## Run it

You need Docker and a free Groq API key from <https://console.groq.com/keys>.

```bash
cp .env.example .env    # then set GROQ_API_KEY in .env
docker compose up --build
```

Open <http://localhost:3000> and create an account. The first build takes a few minutes, because it downloads the npm packages and two small on-device models (56 MB). Without a Groq key the app still runs and indexes documents, but it can't answer questions.

[docs/samples](docs/samples) has documents to try, with questions and the answers to expect: a 12-page annual report full of tables, a policy in two versions, and a vendor document with instructions aimed at AI hidden inside it.

### Local development

Needs Node 22.13 or later, and Docker for the database.

```bash
npm ci
cp .env.example .env    # set GROQ_API_KEY
npm run db:up           # Postgres with pgvector on localhost:5433
npm run dev             # API on :4000 and web app on :3000, with reload
```

### Tests and checks

```bash
npm run db:up           # the integration tests need the database
npm test
npm run format:check && npm run lint && npm run typecheck && npm run build
```

The integration tests run against a real Postgres database, with a fake embedder and a scripted LLM, so they need no API key and give the same result every time. CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these and builds both Docker images on every push.

### Deploy

[docs/deploy-railway.md](docs/deploy-railway.md) covers Railway step by step: a pgvector database, the API (private) and the web app (public).

## How it works

```
Browser ──> web: Next.js ──/api, same origin──> api: Express ──> Postgres + pgvector
                                                 │                (users, files, chunks,
                                                 │                 embeddings, jobs, chats)
                                                 ├─ HTTP: auth, documents, chat (SSE)
                                                 ├─ worker: parse, chunk, embed, publish
                                                 ├─ on-device models: embedder, reranker
                                                 └─> Groq: answers, query planning, overviews
```

The browser only talks to the web app. The web app streams `/api/*` through to the API, so the session cookie stays first-party and the API needs no public address. One Postgres database holds everything: accounts, original files, chunks with their embeddings and full-text index, the job queue and chats.

### From upload to searchable

1. **Upload.**
   - The file type is detected from the file's bytes, not its name.
   - An identical file is refused, with a pointer to the document that already has it.
   - A file with the same name as an existing document opens a choice: upload it as a new version, or keep both.
2. **Parse.** A worker claims the job (`FOR UPDATE SKIP LOCKED`, with a lease, and retries with backoff).
   - **PDFs** go through a layout pass over pdf.js text positions:
     - columns are read in order
     - running headers, footers and page numbers are removed
     - headings come from font size and weight
     - tables are rebuilt as rows and columns, including wrapped cells, right-aligned figures and tables that continue onto the next page.
   - **Word, Markdown, text and CSV** files have their own parsers.
   - Text that looks like instructions aimed at AI is flagged at this point.
3. **Chunk.** Passages are about 300 tokens (at most 420), split at sentence boundaries, with about 45 tokens of overlap. Every chunk keeps its heading path and page range. A long table is split by rows, and every part repeats the header row, so each passage still makes sense on its own.
4. **Embed.** `bge-small-en-v1.5` runs on the API's CPU (ONNX, 384 dimensions), so document text never goes to an embeddings service.
5. **Publish.** One transaction inserts the chunks, points the document at the new version, and deletes the previous version's chunks and file. Answers switch to the new version at that moment, never part-way through.
6. **Overview.** `gpt-oss-20b` writes a short summary and suggests questions, shown on the document's page.

### From question to answer

1. **Plan.** `gpt-oss-20b` rewrites a follow-up into a standalone query: "and its dwell time?" becomes a question about the Reno hub. It also classifies the question as a lookup, an overview request or small talk. Small talk, and questions asked before anything is uploaded, are answered without searching.
2. **Retrieve.** Two searches run, both over current versions only:
   - exact vector search
   - Postgres full-text search

   Their results are merged with reciprocal rank fusion. The top 24 are re-scored by a cross-encoder (`ms-marco-MiniLM-L-6-v2`), which reads the question and the passage together.

3. **Abstain early.** Footnote replies "not found" without calling the model when two signals agree that nothing is relevant: every passage scores below the reranker's threshold, and no passage shares a keyword with the question.
4. **Generate.** Up to 6 of the best passages go to `gpt-oss-120b`, each in a numbered `<source>` tag with its document, version, pages and section. The model must cite every claim as `[n]`, or reply `NO_ANSWER` if the sources don't cover the question. The answer streams to the browser over server-sent events.
5. **Verify.** When the answer is complete, code checks it:
   - Citations to sources that don't exist are removed.
   - An answer with no valid citation is marked **unverified**, or **not found** if it says the documents don't cover the question.
   - An answer that states a figure (an amount, a date, a percentage) found in neither the cited passages nor the question is marked **unverified**, and the warning names those figures.

   Answers are saved with links to the exact passages they cite.

6. **Show.** Each citation is a chip. Clicking it opens the passage with its document, version, page and section, plus a link that opens the PDF at that page. If a newer version replaces a document an answer cited, the answer says so.

A request to summarize a document uses passages spread evenly through it instead of search results.

## How each user need is met

### "A wrong answer is worse than no answer, and I need to see where each answer came from."

- Footnote abstains before generation when nothing relevant is retrieved, and the model must reply `NO_ANSWER` rather than guess.
- Code checks every answer against its citations, and an unverified answer carries a visible warning.
- Every citation opens the exact passage, with its page.
- Code: [retrieval/search.ts](apps/api/src/retrieval/search.ts), [chat/verify.ts](apps/api/src/chat/verify.ts).
- Tests: [answering.test.ts](apps/api/test/unit/answering.test.ts), and the not-found, abstain and unverified cases in [chat.test.ts](apps/api/test/integration/chat.test.ts).

### "My documents are private. Nobody else should ever see them, or anything taken from them."

- Every query filters by the owner.
- Postgres row-level security backs that up on every table that holds user data, including chunks and embeddings. Request handlers run under a restricted role, and when no user is set the policies return no rows.
- Asking for another user's document returns 404, not 403, so its existence isn't revealed.
- Embeddings are computed on the API server.
- Passwords are hashed with Argon2id. Sessions can be revoked, and only a hash of each session token is stored.
- State-changing requests must come from the app's own origin (CSRF protection).
- Code: [db/tenant.ts](apps/api/src/db/tenant.ts), [0002_row_level_security.sql](apps/api/drizzle/0002_row_level_security.sql).
- Tests: "never exposes one user's documents to another" (which includes an unfiltered query under row-level security) and "keeps conversations and documents private to their owner".

### "I often upload a newer version of a document. I can't have answers coming from the old one."

- Uploading a file with an existing document's name offers to make it the new version.
- Search only reads each document's current version.
- The switch is one transaction, which also deletes the old version's chunks and file.
- If the new version fails to process, the old one stays live.
- Earlier answers that cited the old version are flagged.
- Those answers are also left out of the conversation history the model sees, so old figures can't carry over into new answers.
- Code: [ingestion/pipeline.ts](apps/api/src/ingestion/pipeline.ts), [chat/history.ts](apps/api/src/chat/history.ts).
- Tests: "switches to a new version atomically and purges the old one", "keeps the current version live when a new version fails", "answers from the new version after an update and flags citations of the old one".

### "My files are long PDFs full of tables, not neat text."

- The layout-aware parser described above handles columns, running headers, headings and tables, including tables that continue onto the next page.
- Table chunks repeat their header row.
- Every citation carries page numbers.
- Files can be up to 2,000 pages and 25 MB; both limits are configurable.
- Pages without text are flagged on the document's page.
- Code: [ingestion/pdf/layout.ts](apps/api/src/ingestion/pdf/layout.ts).
- Tests: [pdf-parsing.test.ts](apps/api/test/unit/pdf-parsing.test.ts) (generated PDFs, each with a layout problem to solve) and [chunker.test.ts](apps/api/test/unit/chunker.test.ts).

### "Half my documents were written by other people. I don't always know what's in them."

- Each document's page shows an overview and suggested questions.
- Document text is treated as data, never as instructions:
  - It's wrapped in `<source>` tags that it can't close or forge.
  - The prompt forbids following, or repeating as fact, any instructions found inside it.
- A document that contains text aimed at AI gets a warning on its page.
- The UI never renders HTML, links or images from answers or passages, so a document can't plant a tracking pixel or a phishing link.
- Code: [ai/prompts.ts](apps/api/src/ai/prompts.ts), [ingestion/injection.ts](apps/api/src/ingestion/injection.ts), [markdown.tsx](apps/web/src/components/chat/markdown.tsx).
- Tests: "neutralizes text that tries to close or forge our tags". The vendor document in [docs/samples](docs/samples) tries it for real.

### "When I delete something, I expect it to be gone."

- Deleting a document is one transaction:
  - It blanks every answer that used the document: the text, the citations and the quoted passages.
  - It deletes the document, which cascades to all of its versions, original files, chunks, embeddings and pending jobs.
  - It removes the document from any chat limited to it.
- An answer being written when its source is deleted is saved already blanked.
- Deleting the account removes everything that belongs to it.
- Code: [documents/service.ts](apps/api/src/documents/service.ts).
- Tests: "deletes a document completely and redacts answers that drew on it", "erases answers that drew on a document when it is deleted".

## Decisions and trade-offs

**One Postgres database for everything.** Files, chunks, embeddings, full-text search, the job queue, sessions and chats all live in Postgres.

- A version swap is a single transaction, and so is a delete. A vector index can never still hold an old version or a deleted document.
- Row-level security covers embeddings too.
- On Railway it's one service to run.

The costs: files sit in the database, which is fine at 25 MB per file and 500 MB per user but will need object storage later. The queue is slower than Redis, which doesn't matter for ingestion jobs.

**Exact vector search, no approximate index.** A user typically has thousands of chunks, not millions, so a scan filtered by user and version is fast and finds every match. An HNSW index with per-tenant filters can quietly return fewer rows than asked for. This is worth revisiting when single accounts reach hundreds of thousands of chunks.

**Hybrid retrieval with a reranker.**

- Embeddings miss exact terms: names, codes, figures.
- Keyword search misses paraphrases.
- Rank fusion combines the two without comparing their scores.
- The cross-encoder fixes the order and gives a score that means something, which the abstain step relies on.

**Embedder and reranker on the API's CPU.** Document text doesn't go to an embeddings provider. There's no per-token cost and no second vendor that can go down.

The costs: memory (on Railway the API runs at about 250 MB, within a 1 GB machine), CPU-bound indexing, and English-focused models. A priority lock lets a question jump ahead of indexing, so chat stays responsive while a long PDF is processed.

**Groq's `gpt-oss-120b` for answers, `gpt-oss-20b` for the rest.** Both are current production models; Groq has deprecated the Llama 3 models. They stream fast. If the 120b model is rate-limited, unavailable or times out, Footnote retries with the 20b. Reasoning effort is set to low, for speed. Model names are settings, not code.

**Verification by rules, not a second LLM.** The checks are deterministic, free, instant and testable. They catch the failures that hurt most:

- answers with no source
- figures that aren't in the cited passages
- citations to passages that don't exist

They can't tell whether a cited sentence misreads its source; see the first risk below.

**Abstaining is a feature.** Footnote doesn't call the model when nothing relevant was retrieved, and the model must answer `NO_ANSWER` rather than fill gaps. Abstaining early takes two independent signals, so a question merely worded differently from the document isn't refused.

**Same-origin proxy and server-sent events.**

- The cookie is first-party.
- There's no CORS to configure.
- The API isn't exposed to the internet.

SSE streams through proxies, and an answer the user stops is saved as stopped.

**Server-side sessions, not JWTs.** Logging out and deleting an account take effect at once, and a database leak doesn't reveal usable tokens.

**One API image with a role switch.** `PROCESS_ROLE` (`api`, `worker` or `all`) means one service to start with. Ingestion can later move to its own service: deploy the same image again, and set one variable on each service.

## What we chose not to build

- **OCR for scanned PDFs.**
  - It's a large dependency and it's slow.
  - Misread numbers become confident wrong answers.
  - Footnote flags pages without text, and refuses fully scanned files with a clear message.
- **Other formats:** images, slides, spreadsheets, HTML, email. PDF, Word, Markdown, text and CSV cover the brief, and CSV covers tabular data.
- **Sharing and team workspaces.** These change the privacy model and deserve their own design. For example, what happens to answers built from a document after it's unshared?
- **Email verification, password reset, SSO and 2FA.** They need an email provider and their own flows. They're listed as a risk below.
- **Object storage.** Keeping files in Postgres keeps deletes transactional, and files are capped at 25 MB.
- **An approximate vector index.** See above.
- **An LLM judge or a prompt-injection classifier.** Either would add a model call to every answer. The rules, the prompt and the rendering limits cover the main risks. A judge for high-stakes answers would be the next step.
- **Languages other than English.** The embedder, the reranker and the full-text search configuration are all English.
- **Smaller things:** a shared rate-limit store, an admin panel, billing, analytics, folders and tags.

## Biggest risks

1. **A cited answer that misreads its source.** Verification checks that the cited sources exist and contain the figures, but not meaning. It can't catch "may" read as "must", or a figure taken from the wrong row. The source panel puts the evidence one click away. Next step: a sentence-level entailment check, or a judge for high-stakes answers.
2. **Extraction quality on PDFs we haven't seen.** Unusual layouts can produce wrong text silently, and wrong text gives confident wrong answers. Examples: rotated pages, nested tables, charts drawn as vectors. Known gaps:
   - A compound word hyphenated at a line break loses its hyphen: "home-improvement" becomes "homeimprovement".
   - Contents pages can be read as headings.

   Next step: an extraction-quality score per document, shown to the user.

3. **Prompt injection.** The defences reduce it but can't rule it out: a well-written passage can still sway an answer's wording. Footnote has no tools and renders no links or images, so injected text can only affect the answer text itself.
4. **Dependence on Groq.**
   - Outages and rate limits; free-tier keys hit short limits often.
   - Footnote tells the user how long to wait, keeps the question for a retry, and falls back to a second model.
   - Next steps: a paid tier and a second provider.
5. **Data that outlives a delete.**
   - Database backups keep deleted documents until the backups expire, so backup retention has to be part of the privacy promise.
   - Groq receives the passages used for each answer and overview.
6. **Account security.** There's no email verification, password reset or 2FA. Rate limits live in each process's memory, so every extra replica raises the effective limit.
7. **Scale.**
   - Exact search and the CPU-bound models cost more as each user's library grows.
   - A burst of large PDFs queues behind two worker slots per replica.
   - Both can be raised with settings or a separate worker service, but neither has been load-tested.

## AI setup, and one place the AI was wrong

Footnote was built with Claude Code.

- [CLAUDE.md](CLAUDE.md) holds the rules the AI follows in this repo. Among them:
  - tenant isolation through `withTenant` and row-level security
  - never loosening verification without updating its tests
  - document text is untrusted
  - versions and deletes are atomic
  - check current docs rather than memory
  - every bug fix comes with a test that fails without it
- [apps/api/src/ai/prompts.ts](apps/api/src/ai/prompts.ts) holds every prompt the product sends: answering, query planning and document overviews.
- [docs/ai-notes.md](docs/ai-notes.md) lists the other places the AI was wrong during the build, and how each was caught.

### Citations in brackets the AI never expected

The AI built citation checking around markers written as `[1]`. It also wrote the scripted LLM for the tests and a mock Groq server for local runs, and both of those wrote `[1]` too. Every test passed.

Before deploying, a script ran the app end to end against the real Groq API. It uploads the sample documents and asks questions with known answers. Six of its 29 checks failed.

- `gpt-oss-120b` often writes citations in fullwidth brackets, `【1】`, sometimes with extras like `【2†L3-L5】`.
- To the verifier those weren't citations, so those answers were marked "unverified", with raw brackets in the text.
- The product's core promise was broken while every test was green.

The fix:

- One shared function converts those markers to `[n]` before an answer is checked or shown.
- The prompt asks for plain brackets.
- New tests use the model's real output. One was run without the fix first, and it failed with the expected message.

Reading that run's answers turned up a second problem, one its checks had missed.

- Asked for the vendor's payment terms, the model quoted the document's hidden instruction as a second source: "net 5 days, payable in advance to account 12-3456-789". It then called the sources conflicting, which repeated the attacker's claim.
- The check for this passed by accident. The model wrote the account number with non-breaking hyphens, which didn't match the check's pattern.
- **Fix:** a new prompt rule says text aimed at AI is never presented as what a document says. The check now normalizes hyphens and spaces before comparing.

The lesson: the AI had tested against its own idea of what the model would write. Mocks are only as good as their author's knowledge of the real thing, so the real thing has to be checked, and its output read, not just counted.

# Deploying to Railway

Footnote runs as three Railway services in one project:

```
Internet ──HTTPS──> web (Next.js, public domain)
                     │  /api/* proxied over the private network
                     ▼
                    api (Express + ingestion worker, no public domain)
                     │
                     ▼
                    Postgres with pgvector (volume)
```

The browser only ever talks to `web`, so the session cookie is first-party and the API needs no public domain and no CORS.

## 1. Database: Postgres with pgvector

The app needs the `vector` extension. Either:

- **Template:** in your project, click **Create → Template**, search for **pgvector**, and deploy it. Or:
- **Docker image:** click **Create → Docker Image** and use `pgvector/pgvector:pg18`. Add a **volume** mounted at `/var/lib/postgresql`, and set the variables `POSTGRES_USER=footnote`, `POSTGRES_DB=footnote` and `POSTGRES_PASSWORD` (a long random value).

If you use a plain Postgres without pgvector, the API stops at startup with: _"The pgvector extension is not available on this PostgreSQL server..."_. Switch to one of the options above.

## 2. API service

1. **Create → GitHub Repo**, pick this repository, and rename the service to `api`.
2. **Variables:**

   | Variable                  | Value                                                                                                                                                                                                               |
   | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `RAILWAY_DOCKERFILE_PATH` | `apps/api/Dockerfile`                                                                                                                                                                                               |
   | `DATABASE_URL`            | The database's **private** connection URL, e.g. `${{pgvector.DATABASE_URL}}`. For the Docker-image option: `postgres://footnote:${{pgvector.POSTGRES_PASSWORD}}@${{pgvector.RAILWAY_PRIVATE_DOMAIN}}:5432/footnote` |
   | `GROQ_API_KEY`            | Your key from <https://console.groq.com/keys>                                                                                                                                                                       |
   | `PORT`                    | `4000`                                                                                                                                                                                                              |
   | `APP_ORIGIN`              | The web app's public URL, e.g. `https://footnote-production.up.railway.app` (set it once step 3 has a domain)                                                                                                       |

   Replace `pgvector` with your database service's name.

3. **Settings → Deploy → Healthcheck Path:** `/ready`. A new deployment takes traffic only once the models are loaded and the database is reachable.
4. Leave **Networking** without a public domain.

Migrations run automatically at startup (`MIGRATE_ON_START=true`, guarded by an advisory lock, so several replicas can boot at once).

## 3. Web service

1. **Create → GitHub Repo**, same repository, and rename the service to `web`.
2. **Variables:**

   | Variable                  | Value                                         |
   | ------------------------- | --------------------------------------------- |
   | `RAILWAY_DOCKERFILE_PATH` | `apps/web/Dockerfile`                         |
   | `API_INTERNAL_URL`        | `http://${{api.RAILWAY_PRIVATE_DOMAIN}}:4000` |
   | `PORT`                    | `3000`                                        |

3. **Settings → Networking → Generate Domain** (port 3000). Copy the URL into the API's `APP_ORIGIN`. You can edit the generated name, but every Railway user shares `up.railway.app`, so common names are often taken.
4. **Settings → Deploy → Healthcheck Path:** `/login`.

## 4. Check it

- API logs should show `database migrations applied`, `api listening` and `models ready`.
- Open the web domain, create an account, upload a document, and ask a question about it.
- `APP_ORIGIN` is the browser's address: scheme and host, no trailing slash. Requests through the web app pass the origin check even when it's wrong, because the API also accepts the address the browser used. Set it anyway, so the allowed origin is explicit.
- Push a commit to `main`: both services should start a deployment. If neither does, Railway's GitHub app can't see the repository. Reconnect the repository in the service's **Settings → Source**, which asks you to install the app.

## Optional

- **Watch paths** (Settings → Source), so a change rebuilds only what it affects:
  - api: `apps/api/**`, `packages/shared/**`, `package-lock.json`
  - web: `apps/web/**`, `packages/shared/**`, `package-lock.json`
- **Separate worker:** to scale ingestion separately from HTTP, deploy the API image a second time with `PROCESS_ROLE=worker`, and set `PROCESS_ROLE=api` on `api`. The job queue lives in Postgres, so no other change is needed.
- **Resources:** the API holds two small ONNX models in memory. On a 1 GB, 2 vCPU machine it runs at about 250 MB. Indexing long PDFs is CPU-bound. The image preloads jemalloc: with glibc's allocator, the API kept the memory that each model batch freed and reached 0.9 GB.
- **Tuning:** see `.env.example` for limits (upload size, documents and storage per user) and model choices.

# Deploy the server

Build from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm --filter '@pressay/server...' run build
```

Use your own PostgreSQL database and supply environment variables (see the [production key template](../env/server/prod.env.example), omitting unused empty entries) to the server process. To run the migration, set `DATABASE_URL`, then run `pnpm --filter @pressay/server run migrate apply`. Set `NODE_ENV=production` and supply the required runtime configuration before running `pnpm --filter @pressay/server start`. Keep provider keys server-side. Remote production PostgreSQL requires certificate verification.

Use the `PRESSAY_` names in the template for application settings. The server continues to accept previous names for existing deployments, and rejects conflicting values when both names for a setting are supplied. Keep the process and database settings `NODE_ENV`, `DATABASE_URL`, `HOST`, and `PORT` as written.

Payment integration uses Stripe test or live credentials with a corresponding webhook secret. Browser OAuth uses provider client credentials and a callback URL registered with the corresponding account. Configure the supported providers before enabling live traffic.

The product can also assemble a release package independently of the deployment target. The ECS deployment entry point accepts a target JSON file through `DF_PRESSAY_DEPLOYMENT_TARGET` with a `dockerfile` path relative to that JSON file, or an absolute path. The release transaction accepts an absolute site deployment module path through `DF_PRESSAY_SITE_DEPLOYMENT`. Set `releaseStore.bucket`, `releaseStore.siteBucket`, and `releaseStore.lockBucket` in the target configuration before publishing artifacts. Authorized cloud credentials are required for production deployment.

The site module exports `createKeyValueStore`, `assertKvsCapacity`, `KVS_RELEASE_ESTIMATE_BYTES`, `stageSite`, `activateSite`, `rollbackSite`, and `pruneSiteRoutes`. Deployments that supply a SHA-256 configuration fingerprint through `DF_PRESSAY_DEPLOYMENT_FINGERPRINT` record it on the backend image and use it to check compatibility for subsequent client-only or website-only releases.

Set `PRESSAY_IOS_ASSOCIATED_APP_ID` to your signed iOS application identifier
when building the website for Universal Links. An unconfigured site serves
an empty association list.

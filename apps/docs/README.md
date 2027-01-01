# useSend documentation

### Updating the API reference

Edit the Hono routes in `apps/web/src/server/public-api`. From the repository root, regenerate the OpenAPI document, the Markdown snippet for Mintlify's `llms-full.txt`, and the SDK types:

```sh
pnpm --filter web exec vitest run src/server/public-api/openapi.unit.test.ts -u
pnpm --filter usesend-js openapi-typegen
```

The test requests `/api/v1/doc` in process and compares both files to the generated contract. Update the expected operation count when adding or removing endpoints. Keep `skill.md` in sync with changes to supported workflows.
- Use of popular components

### Development

Install the [Mintlify CLI](https://www.npmjs.com/package/mintlify) to preview the documentation changes locally. To install, use the following command

```
npm i -g mintlify
```

Run the following command at the root of your documentation (where docs.json is)

```
mintlify dev
```

### Publishing Changes

Install our GitHub App to auto propagate changes from your repo to your deployment. Changes will be deployed to production automatically after pushing to the default branch. Find the link to install on your dashboard. 

#### Troubleshooting

- Mintlify dev isn't running - Run `mintlify install` it'll re-install dependencies.
- Page loads as a 404 - Make sure you are running in a folder with `docs.json`

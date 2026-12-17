# Contribute to AntiSlop Web

If you suspect a vulnerability, [report it privately](SECURITY.md). Do not
open a public issue or pull request.

## Start a change

1. Find an [open issue](https://github.com/14tinchov/antislop-web/issues)
   or propose one in English. Describe the expected behavior and how to
   reproduce the problem with synthetic data.
2. Confirm with a maintainer that the issue is ready and has no open blockers.
3. Fork the repository. Create a branch from the latest upstream `main`.

Keep credentials, local paths, run directories, raw captures, private
screenshots, and unlicensed assets out of commits, issues, and pull requests.
Get separate permission for external captures, model calls, and publication.

## Test the change

Use Node.js 22 and npm to match [CI](.github/workflows/ci.yml). Run these
commands from the repository root:

```sh
npm ci
npx --no-install playwright install chromium
npm run doctor
npm test
```

On Linux, use `npx --no-install playwright install --with-deps chromium`
to install missing system libraries. To repeat one CI test shard, run
`npm test -- --test-shard=1/2` or `npm test -- --test-shard=2/2`.
For the tarball check, follow [Audit the installed package](README.md#audit-the-installed-package).

For behavior changes, extend an existing test when possible. Use a synthetic
fixture such as [the example page](examples/synthetic.html). Show that the
check accepts the expected result and rejects a deliberate defect. See the
[verification guide](docs/testing.md) for examples.

## Submit a pull request

Open one pull request per issue against `main`. Link the issue and describe
the behavior change in English. List the commands you ran, their results,
and anything you could not verify.

The latest revision needs independent review and passing CI, including both
test shards and the tarball check. Do not push directly to `main`.

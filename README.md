# Haystack

An open-source GitHub App and report launcher for bugs that depend on the state of an application. Keep the report URL and recreate the two previews from the same saved setup when they expire.

An app adapter prepares the fixture, knows which revisions to run, and defines what a healthy browser preview looks like. Keep the adapter and any private application code with that application. The [grocery checkout example](https://github.com/WillRaphaelson/railway-clickable-repro) shows a full replay with synthetic data and a state sweep.

## Run the self-hosted prototype

1. Prepare a Railway sandbox checkpoint in a dedicated project. Put both builds and the synthetic fixture in it. Each start command should run a guarded HTTP preview with a readiness endpoint that returns `{"ready":true,"variant":"before"}` or `{"ready":true,"variant":"fixed"}`. Public sandbox HTTPS routes require the sandbox to join the environment's private network, so use an isolated project.
2. Copy [the example manifest](examples/case.json) to `case.local.json` and set your project, environment, checkpoint, commands, and full revision SHAs. Start commands come from the operator's manifest. `forwardEnv` names the test-only configuration to pass into a sandbox. The launcher also supplies `HAYSTACK_GATE_PASSWORD` to the preview guard.
3. With the Railway CLI authenticated, set `HAYSTACK_GATE_PASSWORD` and run `npm start`. Open `http://127.0.0.1:8080/reports/a-b-example` and use the report user `repro` with your gate password. The first open restores both VMs. Subsequent opens reuse healthy previews or restore both from the checkpoint.
4. For a private source repository, use `node archive.mjs owner/repo COMPLETE_SHA source.tar.gz`. Set `HAYSTACK_GITHUB_CONTENTS_TOKEN` to a repo-scoped installation token, or use the existing authenticated GitHub CLI. The downloader requests an expiring GitHub redirect and fetches it without forwarding the repository token.

## Connect a GitHub App

Configure the webhook as `/webhooks/github`. Subscribe to issue events and grant Issues read/write on the selected repository. Set the webhook secret in both GitHub and `HAYSTACK_GITHUB_WEBHOOK_SECRET`. Add `HAYSTACK_GITHUB_APP_CLIENT_ID` and the PEM-formatted `HAYSTACK_GITHUB_APP_PRIVATE_KEY` to the launcher environment. Add `github: { "repository": "owner/repo", "label": "haystack", "origin": "https://your-launcher.example" }` to your local manifest. A signed issue-label event for that repository posts the stable report URL. The browser opening that URL starts the previews.

The launcher is a single-process reference implementation. Keep source archives, auth keys, manifest secrets and fixture data outside Git. Review actual repository access in the GitHub App installation before connecting it.

- [Railway sandbox checkpoints](https://docs.railway.com/sandboxes#checkpoints)
- [GitHub App webhook tutorial](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-a-github-app-that-responds-to-webhook-events)
- [GitHub repository archives](https://docs.github.com/en/rest/repos/contents#download-a-repository-archive-tar)

# opencode-scheduled-jobs

Run OpenCode prompts on a schedule on macOS, and manage them from the agent or from OpenCode Desktop.

[opencode-scheduler](https://github.com/different-ai/opencode-scheduler) introduced scheduled OpenCode jobs on launchd, but it's an OpenCode V1 plugin and doesn't load in OpenCode V2. This plugin is a V2 replacement that **reads and writes the same files**, so jobs you already scheduled keep running and show up without migration.

- **Agent tools:** `schedule_job`, `list_jobs`, `get_job`, `update_job`, `delete_job`, `run_job`, `stop_job`, `pause_job`, `resume_job`.
- **OpenCode Desktop:** a **Scheduled jobs** side panel with each job's schedule, next run, run history and log. You can create, edit, run, stop, pause and delete jobs from it.
- **Titlebar pill:** shows how many jobs are running or failed, and opens the panel.
- **Settings page and `/jobs` command:** other ways to reach the same panel.

> The OpenCode Desktop plugin API is experimental, so the panel may need updates as OpenCode changes.

## Install

The plugin isn't published to npm yet, so install from a checkout. Add the plugin to your **global** OpenCode config. OpenCode Desktop only loads plugin UIs from the global config.

```sh
git clone https://github.com/jhutchings1/opencode-scheduled-jobs.git
cd opencode-scheduled-jobs
bun install
bun run build
```

Without bun, `npm install` and `npx vite build` work too.

Build before you add the path to your config. OpenCode looks for the Desktop panel's bundle when it first loads the plugin. If `dist/` doesn't exist yet, the panel stays missing even after you build, and reloading the config or turning the plugin off and on doesn't bring it back. Run `opencode service restart`, then reopen OpenCode Desktop.

Then add the checkout's absolute path to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-scheduled-jobs"],
}
```

Re-run `bun run build` after you pull new changes.

Jobs run through a supervisor script that the plugin copies to `~/.config/opencode/scheduler/supervisor.pl` once and never updates. To pick up changes to `scheduler/supervisor.pl`, copy it over from the checkout:

```sh
cp scheduler/supervisor.pl ~/.config/opencode/scheduler/supervisor.pl.new && mv ~/.config/opencode/scheduler/supervisor.pl.new ~/.config/opencode/scheduler/supervisor.pl
```

Runs already in progress keep the old copy.

If you used `opencode-scheduler`, remove it from your config. Your existing jobs keep running either way, because launchd runs them, not the plugin.

## Use

Ask the agent:

```text
Every weekday at 9:00, summarize yesterday's commits in this repo and write them to notes/daily.md.
```

The agent calls `schedule_job` with a cron expression, the working directory and the prompt. Or open the **Scheduled jobs** panel in OpenCode Desktop and click **New job**.

Each run starts `opencode run` in the job's working directory with your normal configuration. Runs are non-interactive: questions are denied, so write prompts that can finish on their own.

Every run creates a session, which lands in the sidebar's Unread list. To cut the noise, set **Auto-archive run sessions** on the job: **Successful runs only** archives runs that succeed and leaves failures visible, and **Every run** archives them all. It's off by default. Archived sessions can be restored from the archive.

Auto-archive only works while OpenCode's background service has the plugin loaded. The plugin spots a run's session by its prompt, in the job's working directory, while the job's run lock is held. A session you start by hand with the same prompt in the same directory while the job runs is archived too.

## How it works

Each job is a JSON file plus a launchd agent:

| Path | Contents |
|---|---|
| `~/.config/opencode/scheduler/scopes/<scope>/jobs/<slug>.json` | Job definition and last-run status |
| `~/.config/opencode/scheduler/scopes/<scope>/runs/<slug>.jsonl` | One line per finished run |
| `~/.config/opencode/scheduler/scopes/<scope>/locks/<slug>.json` | Present while a run is active |
| `~/.config/opencode/logs/scheduler/<scope>/<slug>.log` | Run output |
| `~/Library/LaunchAgents/com.opencode.job.<scope>.<slug>.plist` | launchd agent |

The launchd agent runs `scheduler/supervisor.pl`, which takes the lock, runs `opencode run`, enforces the job's timeout and records the run. A scope groups jobs by working directory.

- **Delete** removes the job and its launchd agent. Run history and logs are kept.
- **Pause** unloads the launchd agent without deleting the job. **Resume** loads it again.
- **Stop** ends the active run's process group, the same way the supervisor handles a timeout.
- **Stuck:** a run counts as stuck after its timeout, or after 24 hours when the job has no timeout. Set a timeout on jobs that could hang.

Prompts are stored in plain text in job files and logs. Don't put secrets in them.

## Develop

```sh
bun install
bun run dev        # rebuild the Desktop bundle on change; Desktop reloads it
bun run typecheck
bun test
```

To use a local checkout, put its absolute path in your global config's `plugins`, then run `bun run build`.

To test the server part without changing your global config, create `.opencode/opencode.jsonc` in the checkout (it's gitignored) with the checkout's absolute path in `plugins`. Then call the RPC:

```sh
opencode api post "/api/rpc/scheduled-jobs/list?location%5Bdirectory%5D=$PWD" --data '{"input":{}}'
```

Tests run against a temporary `HOME` with a stub `launchctl`, and refuse to run if any path resolves outside it.

To release, bump `version` in `package.json`, merge to `main`, then push a matching tag (for example `git tag v0.2.0 && git push origin v0.2.0`). The release workflow runs the checks, builds, and attaches the `npm pack` tarball to a GitHub Release.

## License

MIT. Includes code from [opencode-scheduler](https://github.com/different-ai/opencode-scheduler), also MIT. See [LICENSE](LICENSE).

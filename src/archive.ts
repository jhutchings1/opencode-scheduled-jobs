// Archives the sessions that scheduled runs create, for jobs with autoArchive set. `opencode run` can't tag the session
// it creates, so a session counts as a scheduled run when it receives the job's exact prompt, in the job's working
// directory, while the job's supervisor holds the run lock.
import type { Plugin } from "@opencode/plugin"
import { autoArchiveOf, promptOf } from "./jobs.ts"
import * as Launchd from "./launchd.ts"
import type { AutoArchive } from "./rpc.ts"
import * as Store from "./store.ts"

type Context = Plugin.Context
type Mode = Exclude<AutoArchive, "off">

const FINISHED = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"] as const

// `opencode run` joins its message arguments, quoting any that contain a space. v2.2.5 also repeats the arguments that
// follow `--`, so accept the prompt as-is, quoted once, or quoted twice.
function cliMessage(args: string[]) {
  return args.map((arg) => (arg.includes(" ") ? `"${arg.replace(/"/g, '\\"')}"` : arg)).join(" ")
}

export function isJobPrompt(text: string, prompt: string) {
  if (!prompt.trim()) return false
  const received = text.trim()
  return [prompt, cliMessage([prompt]), cliMessage([prompt, prompt])].some((candidate) => candidate.trim() === received)
}

export async function findScheduledRun(directory: string, text: string): Promise<Mode | undefined> {
  const scopeId = Store.deriveScopeId(directory)
  for (const entry of await Store.listJobs()) {
    if (!entry.readable || entry.scopeId !== scopeId) continue
    const mode = autoArchiveOf(entry.job)
    if (mode === "off" || !isJobPrompt(text, promptOf(entry.job))) continue
    if (await Store.readLiveLock(entry.scopeId, entry.slug)) return mode
  }
  return undefined
}

export function shouldArchive(mode: Mode, event: (typeof FINISHED)[number]) {
  return mode === "always" || event === "session.execution.succeeded"
}

// The plugin API's session.update ignores `archived` (OpenCode 2.2.5), so go through the HTTP API, which honors it.
// `opencode api` targets the background service, which is where scheduled runs and this plugin live.
async function archive(sessionID: string) {
  const result = await Launchd.exec(Launchd.findOpencode(), ["api", "PATCH", `/api/session/${sessionID}`, "-d", JSON.stringify({ archived: true })])
  if (result.code !== 0) throw new Error(result.stderr.trim() || `opencode api exited ${result.code}`)
}

export async function registerAutoArchive(ctx: Context) {
  const pending = new Map<string, Mode>()

  const hook = await ctx.session.hook("prompt", async (input) => {
    try {
      const text = input.prompt.text
      if (!text.trim()) return
      const session = await ctx.session.get({ sessionID: input.sessionID })
      if (session.parentID) return
      const mode = await findScheduledRun(session.location.directory, text)
      if (mode) pending.set(input.sessionID, mode)
    } catch (error) {
      // Never block or fail a prompt over archiving.
      console.error("[scheduled-jobs] could not check prompt for auto-archive", error)
    }
  })

  // Archive once the run finishes rather than when it starts, so the session stays visible while it works.
  const abort = new AbortController()
  void (async () => {
    for await (const event of ctx.event.subscribe({ types: FINISHED, signal: abort.signal })) {
      const mode = pending.get(event.data.sessionID)
      if (!mode) continue
      pending.delete(event.data.sessionID)
      if (!shouldArchive(mode, event.type)) continue
      await archive(event.data.sessionID).catch((error: unknown) =>
        console.error("[scheduled-jobs] could not archive session", event.data.sessionID, error),
      )
    }
  })().catch((error: unknown) => {
    if (!abort.signal.aborted) console.error("[scheduled-jobs] auto-archive stopped listening for runs", error)
  })

  return {
    async dispose() {
      abort.abort()
      pending.clear()
      await hook.dispose()
    },
  }
}

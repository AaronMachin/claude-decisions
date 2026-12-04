import type { EngineInterface } from 'claude-code'

type Env = Record<string, string | undefined>

/**
 * True inside an InOut tab whose decisions plugin is installed: InOut's own plugin handles decisions there, so the mod does nothing.
 * The plugin folder is InOut's paths.PluginDir: `$INOUT_STATE_DIR/plugins/decisions`, or `~/.local/share/inout/plugins/decisions`.
 * `isFolder` should follow a symlink, so a broken one counts as not installed. Any failure means "don't stand down".
 */
export async function standDown(env: Env, isFolder: (path: string) => boolean | Promise<boolean>): Promise<boolean> {
  try {
    if (!env.INOUT_TAB_ID) {
      return false
    }
    const state = env.INOUT_STATE_DIR || `${env.HOME ?? ''}/.local/share/inout`

    return (await isFolder(`${state}/plugins/decisions`)) === true
  } catch {
    return false
  }
}

/** Reads the three variables through the engine (the module has no process of its own); any throw means "don't stand down". */
export async function standingDown($: Pick<EngineInterface, 'env' | 'fs'>): Promise<boolean> {
  try {
    const read = async (value: Promise<unknown>): Promise<string | undefined> => {
      const v = await value.catch(() => undefined)
      return typeof v === 'string' ? v : undefined
    }
    const env: Env = {
      INOUT_TAB_ID: await read($.env.get('INOUT_TAB_ID')),
      INOUT_STATE_DIR: await read($.env.get('INOUT_STATE_DIR')),
      HOME: await read($.env.get('HOME')),
    }

    // stat follows a link and rejects when it leads nowhere, which exists is not documented to do.
    return await standDown(env, async path => (await $.fs.stat(path)).kind === 'dir')
  } catch {
    return false
  }
}

let standing = false

/** Set at each session start; every hook below passes straight through while it is true. */
export function setStandingDown(value: boolean): void {
  standing = value
}

export function isStandingDown(): boolean {
  return standing
}

/** What a decisions tool answers while the mod stands down: its tools can't be unregistered, so they say where to go. */
export function refusal(tool: string): { deny: string } {
  if (tool.endsWith('decisions_search') || tool.endsWith('decisions_related')) {
    return { deny: 'Inside InOut the decisions plugin handles this: use mcp__inout__decisions_list, or mcp__inout__decisions_get with repo "all".' }
  }
  if (tool.endsWith('decisions_session')) {
    return { deny: 'Inside InOut there is no session record yet: carry on without it.' }
  }
  return { deny: `Inside InOut the decisions plugin handles this: use mcp__inout__${tool.replace(/^mcp__decisions__/, '')}.` }
}

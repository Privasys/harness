/**
 * Save to Drive, in a previewed file's toolbar (attested-harness fork).
 *
 * The button only asks the Privasys shell (web/privasys-shell.js) to run the
 * save: the shell opens Drive's own picker on this click, where the holder
 * chooses the folder, checks the answer, and hands the pick to the proxy,
 * which streams the file. Nothing about the pick ever comes back here: the
 * shell reports the outcome itself. Off the platform there is no shell and
 * the button is not drawn.
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { IconUploadOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './TextPreview.module.css'

interface PrivasysDrivePick {
  save(path: string): Promise<unknown>
}

function drivePick(): PrivasysDrivePick | undefined {
  return (globalThis as { __PRIVASYS_DRIVE_PICK__?: PrivasysDrivePick }).__PRIVASYS_DRIVE_PICK__
}

/**
 * The toolbar button.
 * @param props - the previewed file's path in the workspace.
 * @returns the button, or nothing off the platform.
 */
export function PrivasysSaveToDrive({ absolutePath }: { readonly absolutePath: string }): ReactNode {
  const [busy, setBusy] = useState(false)
  const pick = drivePick()
  if (pick === undefined) return null
  return (
    <Tooltip label="Save to Drive" side="bottom" delayMs={500}>
      <button
        type="button"
        className={css.tool}
        aria-label="Save to Drive"
        aria-busy={busy}
        disabled={busy}
        data-privasys-save-to-drive
        onClick={() => {
          setBusy(true)
          void pick.save(absolutePath).catch(() => undefined).finally(() => { setBusy(false) })
        }}
      >
        <IconUploadOutlineRegular />
      </button>
    </Tooltip>
  )
}

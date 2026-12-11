/**
 * The strip above the message box while the person's working files are locked
 * (attested-harness fork), in the `conversation.input.dock` seat.
 *
 * The proxy sends nothing to the model while they are (holders.go), so the
 * reason and its one remedy belong where the person types. The state and the
 * unlock request are the Storage page's own store, which lives in the
 * settings package and is reached through the page (privasys-storage.ts):
 * this package cannot import it, and a second copy would open a second socket.
 */
import { useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './PrivasysLockedFiles.module.css'

interface StorageBridge {
  subscribe: (listener: () => void) => () => void
  snapshot: () => { state?: { working_files?: string }; busy: boolean; folderAsk?: string }
  unlock: () => void
}

const READY = 'privasys-storage-ready'

function bridge(): StorageBridge | undefined {
  return (globalThis as { __PRIVASYS_STORAGE__?: StorageBridge }).__PRIVASYS_STORAGE__
}

function subscribe(listener: () => void): () => void {
  const b = bridge()
  if (b !== undefined) return b.subscribe(listener)
  // The settings package may load after this one.
  let off: (() => void) | undefined
  const ready = (): void => {
    off = bridge()?.subscribe(listener)
    listener()
  }
  globalThis.addEventListener(READY, ready, { once: true })
  return () => {
    globalThis.removeEventListener(READY, ready)
    off?.()
  }
}

const snapshot = (): ReturnType<StorageBridge['snapshot']> | undefined => bridge()?.snapshot()

type Props = PropsRuntime<'conversation.input.dock'> & PropsLocale<'chat'>

/** Renders nothing unless the working files are locked. */
export function PrivasysLockedFiles(_: Props) {
  const view = useSyncExternalStore(subscribe, snapshot)
  if (view?.state?.working_files !== 'locked') return null
  const sent = view.folderAsk === 'sent'
  return (
    <section className={css.root} role="status" data-testid="privasys-locked-files">
      <StateDot state="warning" size={10} />
      <div className={css.text}>
        <strong>Your files are locked</strong>
        <span>
          {sent ? 'Approve the request on your phone and they open again.'
            : view.folderAsk === 'failed' ? 'That could not be sent to your wallet; try again in a moment.'
              : 'Unlock them with your Privasys wallet to go on. Messages are not sent until then.'}
        </span>
      </div>
      <Button variant="primary" size="sm" disabled={view.busy || sent} onClick={() => { bridge()?.unlock() }}>
        {sent ? 'Sent to your wallet…' : 'Unlock with your wallet'}
      </Button>
    </section>
  )
}

/**
 * The signed-in user's panel (attested-harness fork): the same modal as
 * Settings (SettingsRoot's panel, nav rail and content column, drawn with
 * SettingsRoot.module.css so the two read as one family), with its own pages.
 *
 *   Your name                         what the assistant calls you (profile.json
 *                                     in your Drive folder, privasys-profile.ts)
 *   Privacy policy, Terms of service  the brand's own pages (brand.json
 *                                     "legal"), shown in the content column
 *   Sign out                          ends the sealed session in this browser
 *
 * The pages to come (your language, your default instructions) are more
 * entries in PAGES.
 *
 * The legal pages are the brand's public web pages, framed as they are: the
 * browser fetches them from the brand's site, never through the enclave, and
 * only once the page is opened.
 */
import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  Button, IconCloseOutlineRegular, IconDeliverDocMedium, IconPersonalizationOutlineMedium, IconShieldOutlineMedium, IconUserOutlineMedium, useModalLayer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { PRIVASYS_LEGAL } from './privasys-legal.ts'
import { save, snapshot, subscribe } from './privasys-profile.ts'
import root from './SettingsRoot.module.css'
import css from './PrivasysSettings.module.css'

interface PrivasysShellHooks {
  logout?: () => void
  /** The signed-in user's Display Name (the `profile`-scope `name` claim). */
  userName?: () => string | undefined
}

export function shellHooks(): PrivasysShellHooks {
  return (globalThis as { __PRIVASYS_SHELL__?: PrivasysShellHooks }).__PRIVASYS_SHELL__ ?? {}
}

export function SignOutIcon({ size = 16, className }: { size?: number; className?: string | undefined }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true" className={className}>
      <path d="M6.5 14H3.3A1.3 1.3 0 0 1 2 12.7V3.3A1.3 1.3 0 0 1 3.3 2h3.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="m10.5 11.2 3.2-3.2-3.2-3.2M13.7 8H6.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

type PageId = 'name' | 'instructions' | 'privacy' | 'terms' | 'sign-out'

interface Page {
  id: PageId
  label: string
  icon: ReactNode
}

const PAGES: readonly Page[] = [
  { id: 'name', label: 'Your name', icon: <IconUserOutlineMedium className={root.navIcon} size={16} /> },
  { id: 'instructions', label: 'Your instructions', icon: <IconPersonalizationOutlineMedium className={root.navIcon} size={16} /> },
  { id: 'privacy', label: 'Privacy policy', icon: <IconShieldOutlineMedium className={root.navIcon} size={16} /> },
  { id: 'terms', label: 'Terms of service', icon: <IconDeliverDocMedium className={root.navIcon} size={16} /> },
  { id: 'sign-out', label: 'Sign out', icon: <SignOutIcon className={root.navIcon} /> },
]

function LegalPage({ href, title }: { href: string; title: string }) {
  return (
    <div className={css.legal}>
      <a className={css.external} href={href} target="_blank" rel="noopener noreferrer">Open in a new tab</a>
      <iframe
        className={css.frame}
        src={href}
        title={title}
        referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  )
}

function NamePage() {
  const profile = useSyncExternalStore(subscribe, snapshot)
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [saved, setSaved] = useState(false)
  const value = draft ?? profile.name
  const submit = async (): Promise<void> => {
    setBusy(true)
    setProblem('')
    const error = await save({ name: value })
    setBusy(false)
    if (error !== '') { setProblem(error); return }
    setDraft(undefined)
    setSaved(true)
  }
  return (
    <div className={css.page}>
      <h2 className={css.title}>What should the assistant call you?</h2>
      <p>
        The assistant addresses you by this name, in every session and in the
        agents that work for you. It is kept in your own Drive folder, beside your
        other settings for this harness.
      </p>
      <input
        className={css.input}
        value={value}
        maxLength={80}
        placeholder="Your name"
        aria-label="Your name"
        onChange={(e) => { setDraft(e.target.value); setSaved(false) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void submit() }}
      />
      <div className={css.actions}>
        <Button variant="primary" size="sm" disabled={busy || draft === undefined} onClick={() => { void submit() }}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </div>
      {problem !== '' && <p className={css.warn}>{problem}</p>}
      {saved && profile.persisted && <p className={css.muted}>Saved. The assistant uses it from your next message.</p>}
      {saved && !profile.persisted && (
        <p className={css.warn}>Used from your next message, but not kept: connect your Drive in Settings, Storage, to keep it.</p>
      )}
    </div>
  )
}

function InstructionsPage() {
  const profile = useSyncExternalStore(subscribe, snapshot)
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [saved, setSaved] = useState(false)
  const value = draft ?? profile.instructions
  const submit = async (): Promise<void> => {
    setBusy(true)
    setProblem('')
    const error = await save({ instructions: value })
    setBusy(false)
    if (error !== '') { setProblem(error); return }
    setDraft(undefined)
    setSaved(true)
  }
  return (
    <div className={css.page}>
      <h2 className={css.title}>Your instructions</h2>
      <p>
        What the assistant should know about how you like to work: your
        language, your tone, what to always do or never do. They go into every
        session and every agent that works for you, after this deployment's own
        rules and before the agent's. Kept in your own Drive folder.
      </p>
      <textarea
        className={css.textarea}
        value={value}
        maxLength={8000}
        rows={10}
        placeholder={'For example:\n- Answer in French.\n- Keep replies short; I will ask for detail.\n- Never send an email without showing me the draft.'}
        aria-label="Your instructions"
        onChange={(e) => { setDraft(e.target.value); setSaved(false) }}
      />
      <div className={css.actions}>
        <Button variant="primary" size="sm" disabled={busy || draft === undefined} onClick={() => { void submit() }}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <span className={css.muted}>{value.length} / 8000</span>
      </div>
      {problem !== '' && <p className={css.warn}>{problem}</p>}
      {saved && profile.persisted && <p className={css.muted}>Saved. The assistant follows them from your next message.</p>}
      {saved && !profile.persisted && (
        <p className={css.warn}>Followed from your next message, but not kept: connect your Drive in Settings, Storage, to keep them.</p>
      )}
    </div>
  )
}

function SignOutPage({ name }: { name: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className={css.page}>
      <h2 className={css.title}>Sign out</h2>
      <p>
        You are signed in as <strong>{name}</strong>. Signing out ends your session
        in this browser. Your conversations and working files stay where they are
        kept, and you sign in again with your wallet.
      </p>
      <div className={css.actions}>
        <Button variant="primary" size="sm" disabled={busy} onClick={() => { setBusy(true); shellHooks().logout?.() }}>
          {busy ? 'Signing out…' : 'Sign out'}
        </Button>
      </div>
    </div>
  )
}

/**
 * Body-portaled modal, the Settings panel's twin: a mask click, the close
 * button and Escape (useModalLayer) close it.
 */
export function PrivasysUserPanel({ name, onClose }: { name: string; onClose: () => void }) {
  const [active, setActive] = useState<PageId>('name')
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  useModalLayer(panel, true, onClose)

  return createPortal((
    <div className={root.overlay} role="presentation">
      <div className={root.mask} aria-hidden="true" onClick={onClose} />
      {/* The Settings panel's own structure: title, nav, header and options
          are the panel's direct children, each placed in its grid area
          (title header / nav options). A wrapper around any of them lands in
          the first free cell, the narrow title column. */}
      <div ref={panel} tabIndex={-1} className={root.panel} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className={root.navTitle} id={titleId} tabIndex={-1}>{name}</div>
        <nav className={root.nav}>
          <div className={root.navList}>
            {PAGES.map(page => (
              <button
                key={page.id}
                type="button"
                className={clsx(root.navCell, page.id === active && root.active)}
                aria-current={page.id === active ? 'true' : undefined}
                data-modal-autofocus={page.id === active ? '' : undefined}
                onClick={() => { setActive(page.id) }}
              >
                {page.icon}
                <span className={root.navLabel}>{page.label}</span>
              </button>
            ))}
          </div>
        </nav>
        <div className={root.header}>
          <div className={root.actions} />
          <button type="button" className={root.close} onClick={onClose}>
            <IconCloseOutlineRegular size={14} />
            <span className={root.hiddenLabel}>Close</span>
          </button>
        </div>
        <div className={clsx(root.options, (active === 'privacy' || active === 'terms') && css.optionsFill)}>
          {active === 'name' && <NamePage />}
          {active === 'instructions' && <InstructionsPage />}
          {active === 'privacy' && <LegalPage href={PRIVASYS_LEGAL.privacy} title="Privacy policy" />}
          {active === 'terms' && <LegalPage href={PRIVASYS_LEGAL.terms} title="Terms of service" />}
          {active === 'sign-out' && <SignOutPage name={name} />}
        </div>
      </div>
    </div>
  ), document.body)
}

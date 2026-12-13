/**
 * Privasys mark in place of the DeepSeek whale tail on the running Chat
 * status (attested-harness fork). Overrides
 * `packages/client/ui-chat/src/client/chat/RunningWhaleTail.tsx`; the export
 * name is kept so RunningStatus needs no edit. The two panes of the mark
 * pulse in turn while the model works; under reduced motion or forced colours
 * the mark stands still. Monochrome (`currentColor`), like the whale it
 * replaces, so it follows the status line's tone.
 */
import chatCss from './ChatView.module.css'
import css from './PrivasysRunning.module.css'

/**
 * Render the decorative running icon.
 * @returns the Privasys mark, its panes animated by CSS.
 */
export function RunningWhaleTail() {
  return (
    <span className={chatCss.runningIcon} aria-hidden="true">
      <svg className={css.mark} width="100%" height="100%" viewBox="0 0 500 500" fill="none">
        <path className={css.paneA} d="M100 0H450L0 450V100A100 100 0 0 1 100 0Z" fill="currentColor" />
        <path className={css.paneB} d="M500 50V400A100 100 0 0 1 400 500H50L500 50Z" fill="currentColor" />
      </svg>
    </span>
  )
}

/* Adapted from the assistant-ui minimal template. See THIRD_PARTY_NOTICES.md. */
import {
  AuiIf,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
} from '@assistant-ui/react'
import { ArrowDown, ArrowUp, AudioLines, Square } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { inferenceUnavailable } from './runtime'

const LazyMarkdown = lazy(() => import('./Markdown'))

function AssistantText() {
  return (
    <Suspense fallback={<span role="status">メッセージを表示中…</span>}>
      <LazyMarkdown />
    </Suspense>
  )
}

export function ThreadMessage() {
  const isUser = useAuiState((state) => state.message.role === 'user')

  return (
    <MessagePrimitive.Root className={isUser ? 'message user-message' : 'message'}>
      <span className="message-author">{isUser ? 'あなた' : 'AI'}</span>
      {isUser ? <MessagePrimitive.Parts /> : <MessagePrimitive.Parts components={{ Text: AssistantText }} />}
      <ErrorPrimitive.Root>
        <ErrorPrimitive.Message />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Root>
  )
}

function Composer() {
  const aui = useAui()
  const isEmpty = useAuiState((state) => state.composer.isEmpty)
  const isRunning = useAuiState((state) => state.thread.isRunning)

  return (
    <ComposerPrimitive.Root
      className="composer"
      onSubmit={(event) => {
        if (isRunning) return
        event.preventDefault()
        const text = aui.composer().getState().text.trim()
        if (!text) return

        // While disconnected, record only the user's message in this session.
        const item = aui.threadListItem().getState()
        const historyItem = aui.threads.item({ id: item.id })
        aui.thread().append({
          role: 'user',
          content: [{ type: 'text', text }],
          startRun: false,
        })
        aui.composer().setText('')
        if (!item.title) {
          const title = Array.from(text.replace(/\s+/g, ' '))
          const preview = title.slice(0, 36).join('')
          void historyItem.initialize()
            .then(() => historyItem.rename(title.length > 36 ? `${preview}…` : preview))
            .catch((error: unknown) => console.error('チャットを履歴に追加できませんでした。', error))
        }
      }}
    >
      <ComposerPrimitive.Input
        aria-label="メッセージ"
        aria-describedby="composer-note"
        placeholder="メッセージを入力"
        rows={1}
        className="min-w-0 grow resize-none"
      />
      <AuiIf condition={(state) => state.thread.isRunning}>
        <ComposerPrimitive.Cancel className="send-button" aria-label="生成を停止">
          <Square size={17} aria-hidden="true" />
        </ComposerPrimitive.Cancel>
      </AuiIf>
      <AuiIf condition={(state) => !state.thread.isRunning}>
        <button className="send-button" type="submit" aria-label="送信" disabled={isEmpty}>
          <ArrowUp size={20} aria-hidden="true" />
        </button>
      </AuiIf>
    </ComposerPrimitive.Root>
  )
}

export function Thread() {
  return (
    <ThreadPrimitive.Root className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <ThreadPrimitive.Viewport className="conversation" aria-label="会話" tabIndex={0}>
        <AuiIf condition={(state) => state.thread.messages.length === 0}>
          <div className="welcome">
            <div className="welcome-icon"><AudioLines size={26} aria-hidden="true" /></div>
            <h1>新しいチャット</h1>
            <p>{inferenceUnavailable}<br />送信したメッセージはこのセッションに表示されます。</p>
          </div>
        </AuiIf>
        <div className="message-list">
          <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
        </div>
      </ThreadPrimitive.Viewport>
      <div className="composer-dock">
        <ThreadPrimitive.ScrollToBottom className="scroll-button icon-button" aria-label="会話の末尾へ">
          <ArrowDown size={18} aria-hidden="true" />
        </ThreadPrimitive.ScrollToBottom>
        <Composer />
        <p id="composer-note">推論未接続 · AI の応答は生成されません</p>
      </div>
    </ThreadPrimitive.Root>
  )
}

import {
  AssistantRuntimeProvider,
  ThreadListItemPrimitive,
  ThreadListPrimitive,
} from '@assistant-ui/react'
import { Box, Menu, MessageSquare, Plus, Settings, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Thread } from './chat/Thread'
import { inferenceUnavailable, useChatRuntime } from './chat/runtime'

const Diagnostics = lazy(() => import('./inference/Diagnostics'))

type Theme = 'system' | 'light' | 'dark'

function HistoryItem() {
  return (
    <ThreadListItemPrimitive.Root className="history-item">
      <ThreadListItemPrimitive.Trigger className="history-trigger">
        <MessageSquare size={16} aria-hidden="true" />
        <span><ThreadListItemPrimitive.Title fallback="チャット" /></span>
      </ThreadListItemPrimitive.Trigger>
    </ThreadListItemPrimitive.Root>
  )
}

function Sidebar({ onNavigate, onSettings }: { onNavigate?: () => void; onSettings: () => void }) {
  return (
    <ThreadListPrimitive.Root className="sidebar">
      <div className="brand"><Box size={19} aria-hidden="true" /> AxForge</div>
      <ThreadListPrimitive.New className="new-chat" onClick={onNavigate}>
        <Plus size={19} aria-hidden="true" /> 新規チャット
      </ThreadListPrimitive.New>
      <nav className="history" aria-label="チャット履歴" onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('button')) onNavigate?.()
      }}>
        <h2>このセッションの履歴</h2>
        <ThreadListPrimitive.Items components={{ ThreadListItem: HistoryItem }} />
      </nav>
      <button className="settings-button" onClick={onSettings}>
        <Settings size={18} aria-hidden="true" /> 設定
      </button>
    </ThreadListPrimitive.Root>
  )
}

function useVisualViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return

    const root = document.documentElement
    let frame = 0
    let settle = 0
    let restoreScroll = false

    function clearViewport() {
      root.style.removeProperty('--viewport-height')
      root.style.removeProperty('--viewport-top')
    }

    function update() {
      if (!viewport || Math.abs(viewport.scale - 1) > 0.01) {
        // Restore the CSS viewport while native pinch zoom is active.
        clearViewport()
        return
      }

      if (restoreScroll && !document.activeElement?.matches('textarea, input, select, [contenteditable="true"]')) {
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0)
      }
      root.style.setProperty('--viewport-height', `${viewport.height}px`)
      root.style.setProperty('--viewport-top', `${Math.max(0, viewport.offsetTop)}px`)
    }

    function schedule() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }

    function settleViewport(event: Event) {
      restoreScroll = event.type !== 'focusin'
      schedule()
      clearTimeout(settle)
      settle = window.setTimeout(() => {
        update()
        restoreScroll = false
      }, 400)
    }

    const layoutEvents = ['resize', 'orientationchange', 'pageshow', 'focusin', 'focusout']
    schedule()
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    layoutEvents.forEach((event) => window.addEventListener(event, settleViewport))
    document.addEventListener('visibilitychange', settleViewport)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settle)
      viewport.removeEventListener('resize', schedule)
      viewport.removeEventListener('scroll', schedule)
      layoutEvents.forEach((event) => window.removeEventListener(event, settleViewport))
      document.removeEventListener('visibilitychange', settleViewport)
      clearViewport()
    }
  }, [])
}

export default function App() {
  const runtime = useChatRuntime()
  const drawer = useRef<HTMLDialogElement>(null)
  const settings = useRef<HTMLDialogElement>(null)
  const diagnostics = useRef<HTMLDialogElement>(null)
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [theme, setTheme] = useState<Theme>('system')
  useVisualViewport()

  useEffect(() => {
    const wide = window.matchMedia('(min-width: 52rem)')
    function closeDrawer() {
      if (wide.matches) drawer.current?.close()
    }
    wide.addEventListener('change', closeDrawer)
    return () => wide.removeEventListener('change', closeDrawer)
  }, [])

  function openSettings() {
    drawer.current?.close()
    settings.current?.showModal()
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="app" data-theme={theme}>
        <aside className="desktop-sidebar" aria-label="チャットメニュー">
          <Sidebar onSettings={openSettings} />
        </aside>
        <main className="workspace">
          <header className="topbar">
            <div className="flex min-w-0 items-center gap-3">
              <button type="button" className="icon-button mobile-menu" aria-label="チャットメニューを開く"
                onClick={() => drawer.current?.showModal()}>
                <Menu size={22} aria-hidden="true" />
              </button>
              <span className="workspace-title">チャット</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="connection"><span aria-hidden="true" /> 推論未接続</span>
              <button type="button" className="diagnostics-launch" onClick={() => {
                setShowDiagnostics(true)
                diagnostics.current?.showModal()
              }}>推論検証</button>
            </div>
          </header>
          <Thread />
        </main>
        <dialog ref={drawer} className="drawer" aria-label="チャットメニュー"
          onClick={(event) => {
            if (event.target === event.currentTarget) drawer.current?.close()
          }}>
          <button type="button" className="icon-button close-drawer" aria-label="メニューを閉じる"
            onClick={() => drawer.current?.close()}>
            <X size={20} aria-hidden="true" />
          </button>
          <Sidebar onNavigate={() => drawer.current?.close()} onSettings={openSettings} />
        </dialog>
        <dialog ref={settings} className="settings-dialog" aria-labelledby="settings-title">
          <div className="flex items-center justify-between gap-4">
            <h2 id="settings-title">設定</h2>
            <form method="dialog">
              <button className="icon-button" aria-label="設定を閉じる"><X size={20} aria-hidden="true" /></button>
            </form>
          </div>
          <label className="theme-field">
            外観
            <select value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
              <option value="system">システムに合わせる</option>
              <option value="light">ライト</option>
              <option value="dark">ダーク</option>
            </select>
          </label>
          <p>{inferenceUnavailable}</p>
        </dialog>
        <dialog ref={diagnostics} className="diagnostics-dialog" aria-labelledby="diagnostics-title">
          <header className="diagnostics-header">
            <h2 id="diagnostics-title">ローカル推論検証</h2>
            <form method="dialog">
              <button className="icon-button" aria-label="推論検証を閉じる"><X size={20} aria-hidden="true" /></button>
            </form>
          </header>
          {showDiagnostics && <Suspense fallback={<p role="status">検証画面を読み込み中…</p>}><Diagnostics /></Suspense>}
        </dialog>
      </div>
    </AssistantRuntimeProvider>
  )
}

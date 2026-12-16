import {
  MarkdownTextPrimitive,
  memoizeMarkdownComponents,
  type CodeHeaderProps,
} from '@assistant-ui/react-markdown'
import { Copy } from 'lucide-react'
import { useState } from 'react'

function CodeHeader({ language, code }: CodeHeaderProps) {
  const [status, setStatus] = useState('')

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setStatus('コピーしました')
    } catch {
      setStatus('コピーできませんでした。コードを選択してコピーしてください。')
    }
  }

  return (
    <div className="code-header">
      <span>{language || 'コード'}</span>
      <button type="button" className="plain-button" onClick={copyCode}>
        <Copy size={15} aria-hidden="true" /> コピー
      </button>
      <span className={status ? 'code-status' : 'sr-only'} role="status">{status}</span>
    </div>
  )
}

const components = memoizeMarkdownComponents({ CodeHeader })

export default function Markdown() {
  return <MarkdownTextPrimitive className="markdown" components={components} />
}

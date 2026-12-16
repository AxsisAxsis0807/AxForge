import { useLocalRuntime, type ChatModelAdapter } from '@assistant-ui/react'

export const inferenceUnavailable = 'ローカル推論エンジンは未接続です。'

const disconnectedModel: ChatModelAdapter = {
  async run() {
    throw new Error(inferenceUnavailable)
  },
}

export function useChatRuntime() {
  return useLocalRuntime(disconnectedModel)
}

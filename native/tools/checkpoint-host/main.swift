import Foundation

let id = UUID()
let request = GenerationRequest(id: id, messages: [.init(role: .user, content: "日本語 🌱")],
                                maxNewTokens: 16, contextLimit: 512, includeInputIDs: true)
var record = InferenceCheckpoint(request: request, tokens: [42, 7], text: "生成 🌱",
                                 stage: "Decode", state: .paused, error: "iOS expired", attempts: 1)
try record.save()
let restored = try InferenceCheckpoint.read()
precondition(restored?.request.id == id)
precondition(restored?.request.messages.first?.content == "日本語 🌱")
precondition(restored?.tokens == [42, 7] && restored?.text == record.text)
precondition(restored?.stage == "Decode" && restored?.state == .paused)
precondition(restored?.savedAt == record.savedAt && restored?.error == "iOS expired")
precondition(restored?.attempts == 1)
try InferenceCheckpoint.markStopped(id)
let stopped = try InferenceCheckpoint.read()
precondition(stopped?.state == .stopped)
try record.save()
let staleWriter = try InferenceCheckpoint.read()
precondition(staleWriter?.state == .stopped)
record = InferenceCheckpoint(request: .init(id: UUID(), messages: request.messages,
                                           maxNewTokens: 16, contextLimit: 512))
try record.save()
let next = try InferenceCheckpoint.read()
precondition(next?.state == .running)
print("Checkpoint round trip and durable per-task stop passed.")

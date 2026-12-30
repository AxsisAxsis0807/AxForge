# Proposed shared interface v1
UI owner: SwiftUI, persistent conversation store, PDF extraction, GitHub integration, settings. Inference owner: model manifest/download/storage, tokenizer, context validation, backend, resource lifecycle. Shared interface changes require coordination. Separate branches from native/phase1; avoid concurrent edits to shared files and project.yml. No backend-specific types in UI.
Swift interface specification (not compiled):
- prepareModel(): async throws; explicit user-authorized download, progress, verify pinned manifest and atomic publication.
- load(): async throws; local only, ready only after successful initialization.
- generate(request: GenerationRequest): AsyncThrowingStream<GenerationEvent, Error>; request includes UUID, ordered role/content messages, explicit generation options and context limits; reject oversize input rather than truncate.
- stop(requestID: UUID): async; idempotent, wait for terminal acknowledgement; no late text after terminal.
- release(): async throws; serialize with generation, release handles in reverse dependency order; never delete model.
- status/events: idle, downloading, loading, ready, generating, stopping, releasing, failed; progress bytes, text delta, first token latency, token count, tokens/s, terminal reason. Exactly one terminal outcome per accepted request. Reject concurrent generation; distinguish cancellation, EOS, limit and failure. Preserve partial text on stop/error and mark incomplete.
- explicit model deletion separate from release; no implicit deletion on failure.
Use actor or equivalent serialization; UI updates on MainActor. Mock backend for UI tests clearly labeled, never masquerade as real AI. Native backend may own KV/linear state internally. Tokenizer/template/EOS parity, 15 existing cases; greedy reference comparison before alternative sampling. Production context limits measured on device, not inherited from diagnostic 128/64. No silent precision change.

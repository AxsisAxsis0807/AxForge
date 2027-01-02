import Foundation

enum AgentGitReadError: Error {
    case invalidInput, invalidResponse, httpStatus(Int), oversized
}

final class AgentGitReader: NSObject, URLSessionTaskDelegate {
    private let token: String
    private let repository: String
    private let transport: (@Sendable (URLRequest) async throws -> Data)?

    init(repository: String, token: String,
         transport: (@Sendable (URLRequest) async throws -> Data)? = nil) throws {
        let parts = repository.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && $0.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45,46,95].contains($0) } }), !token.isEmpty else {
            throw AgentGitReadError.invalidInput
        }
        self.repository = repository
        self.token = token
        self.transport = transport
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    private func endpoint(_ segments: [String], query: [URLQueryItem] = []) throws -> URL {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard segments.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { throw AgentGitReadError.invalidInput }
        var url = URLComponents()
        url.scheme = "https"
        url.host = "api.github.com"
        url.percentEncodedPath = "/repos/" + repository + "/" + segments.map { $0.addingPercentEncoding(withAllowedCharacters: allowed)! }.joined(separator: "/")
        url.queryItems = query.isEmpty ? nil : query
        guard let endpoint = url.url else { throw AgentGitReadError.invalidInput }
        return endpoint
    }

    func get(_ segments: [String], query: [URLQueryItem] = []) async throws -> Data {
        try await request(url: endpoint(segments, query: query))
    }

    func repositoryMetadata() async throws -> Data {
        var url = URLComponents()
        url.scheme = "https"
        url.host = "api.github.com"
        url.path = "/repos/" + repository
        guard let endpoint = url.url else { throw AgentGitReadError.invalidInput }
        return try await request(url: endpoint)
    }

    func jobLog(id: Int) async throws -> String {
        let url = try endpoint(["actions", "jobs", String(id), "logs"])
        let data = try await request(url: url, allowLogRedirect: true)
        guard let log = String(data: data, encoding: .utf8) else { throw AgentGitReadError.invalidResponse }
        return log
    }

    func graphQL<T: Decodable>(_ query: String, variables: [String: Any], as type: T.Type) async throws -> T {
        let body = try JSONSerialization.data(withJSONObject: ["query": query, "variables": variables])
        let data = try await request(url: URL(string: "https://api.github.com/graphql")!, body: body)
        let result = try JSONDecoder().decode(GraphQLResponse<T>.self, from: data)
        guard result.errors?.isEmpty != false, let value = result.data else {
            throw AgentGitReadError.invalidResponse
        }
        return value
    }

    func dispatchActions(workflow: Int, branch: String, revision: String, operation: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: [
            "ref": branch, "inputs": ["expected_sha": revision, "axforge_operation": operation]
        ])
        _ = try await request(url: endpoint(["actions", "workflows", String(workflow), "dispatches"]),
                              body: body, successStatus: 204)
    }

    func rerunActions(id: Int) async throws {
        guard id > 0 else { throw AgentGitReadError.invalidInput }
        _ = try await request(url: endpoint(["actions", "runs", String(id), "rerun"]),
                              body: Data(), successStatus: 201)
    }

    func createPullRequest(_ intent: AgentPullRequestIntent) async throws -> AgentRemotePullRequest {
        guard intent.target.repository == repository else { throw AgentGitReadError.invalidInput }
        let body = try JSONSerialization.data(withJSONObject: [
            "head": intent.target.branch, "base": intent.base, "title": intent.title,
            "body": intent.body, "draft": true
        ])
        let data = try await request(url: endpoint(["pulls"]), body: body, successStatus: 201)
        return try JSONDecoder().decode(AgentRemotePullRequest.self, from: data)
    }

    private struct GraphQLResponse<T: Decodable>: Decodable {
        struct Failure: Decodable { let message: String }
        let data: T?
        let errors: [Failure]?
    }

    private func request(url: URL, body: Data? = nil, allowLogRedirect: Bool = false, successStatus: Int = 200) async throws -> Data {
        var request = URLRequest(url: url)
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        if let transport { return try await transport(request) }
        return try await receive(request, allowLogRedirect: allowLogRedirect, successStatus: successStatus)
    }

    private func receive(_ request: URLRequest, allowLogRedirect: Bool, successStatus: Int = 200) async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw AgentGitReadError.invalidResponse }
        if allowLogRedirect, http.statusCode == 302,
           let location = http.value(forHTTPHeaderField: "Location"),
           let signed = URL(string: location), signed.scheme == "https",
           signed.user == nil, signed.password == nil, signed.port == nil,
           let host = signed.host?.lowercased(),
           host.hasSuffix(".blob.core.windows.net") || host.hasSuffix(".actions.githubusercontent.com") {
            // Use a fresh request without Authorization and refuse a second redirect.
            do {
                return try await receive(URLRequest(url: signed), allowLogRedirect: false)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                if Task.isCancelled { throw CancellationError() }
                // Do not expose the presigned URL through an underlying transport error.
                throw AgentGitReadError.invalidResponse
            }
        }
        guard http.statusCode == successStatus else { throw AgentGitReadError.httpStatus(http.statusCode) }
        let limit = 2_000_000
        guard response.expectedContentLength <= Int64(limit) else { throw AgentGitReadError.oversized }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw AgentGitReadError.oversized }
            data.append(byte)
        }
        return data
    }

    struct Commit: Decodable { let sha: String }
    struct File: Decodable { let sha: String; let content: String; let encoding: String }

    func head(branch: String) async throws -> String {
        let result = try JSONDecoder().decode(Commit.self, from: await get(["commits", branch]))
        return result.sha
    }

    func read(path: String, revision: String) async throws -> Data {
        guard revision.utf8.count == 40, revision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { throw AgentGitReadError.invalidInput }
        let segments = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        let result = try JSONDecoder().decode(File.self, from: await get(["contents"] + segments, query: [URLQueryItem(name: "ref", value: revision)]))
        guard result.encoding == "base64", let data = Data(base64Encoded: result.content.replacingOccurrences(of: "\n", with: "")) else { throw AgentGitReadError.invalidResponse }
        return data
    }
}

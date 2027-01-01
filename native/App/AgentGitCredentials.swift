import Foundation
import Security

enum AgentCredentialError: Error {
    case invalidInput
    case keychain(OSStatus)
}

actor AgentGitCredentials {
    private let service = "com.axsis.axforge.github.credentials"

    private func query(_ repository: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: repository]
    }

    func save(token: String, repository: String) throws {
        guard !repository.isEmpty, !token.isEmpty,
              token.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
            throw AgentCredentialError.invalidInput
        }
        let base = query(repository)
        let attributes: [String: Any] = [
            kSecValueData as String: Data(token.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(base as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(base.merging(attributes) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw AgentCredentialError.keychain(status) }
    }

    func load(repository: String) throws -> String? {
        var request = query(repository)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw AgentCredentialError.keychain(status) }
        guard let data = result as? Data, let token = String(data: data, encoding: .utf8),
              !token.isEmpty else { throw AgentCredentialError.invalidInput }
        return token
    }

    func remove(repository: String) throws {
        let status = SecItemDelete(query(repository) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw AgentCredentialError.keychain(status)
        }
    }
}

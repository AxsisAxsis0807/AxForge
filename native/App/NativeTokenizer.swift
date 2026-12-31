import Foundation
import JavaScriptCore

struct ModelMessage: Codable, Sendable {
    enum Role: String, Codable, Sendable { case system, user, assistant }
    let role: Role
    let content: String
}

/// The inference executor owns this context and calls it serially.
final class NativeTokenizer {
    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private let context: JSContext
    private let tokenizer: JSValue

    init(directory: URL, script: URL) throws {
        guard let context = JSContext() else { throw Failure(message: "Cannot create JavaScriptCore context.") }
        self.context = context
        let encode: @convention(block) (String) -> [NSNumber] = { text in
            text.utf8.map { NSNumber(value: $0) }
        }
        let decode: @convention(block) ([NSNumber]) -> String = { bytes in
            String(decoding: bytes.map(\.uint8Value), as: UTF8.self)
        }
        context.setObject(encode, forKeyedSubscript: "axforgeUTF8Encode" as NSString)
        context.setObject(decode, forKeyedSubscript: "axforgeUTF8Decode" as NSString)
        context.evaluateScript("""
            globalThis.performance ??= { now: () => Date.now() };
            globalThis.TextEncoder ??= class {
                encode(input = "") { return Uint8Array.from(axforgeUTF8Encode(String(input))); }
            };
            globalThis.TextDecoder ??= class {
                decode(input = new Uint8Array()) {
                    const bytes = ArrayBuffer.isView(input)
                        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
                        : new Uint8Array(input);
                    const value = axforgeUTF8Decode(Array.from(bytes));
                    return value.startsWith("\\uFEFF") ? value.slice(1) : value;
                }
            };
            """)
        try Self.check(context)
        context.evaluateScript(try String(contentsOf: script, encoding: .utf8), withSourceURL: script)
        try Self.check(context)

        func read(_ path: String) throws -> String {
            try String(contentsOf: directory.appendingPathComponent(path), encoding: .utf8)
        }
        func optional(_ path: String) throws -> Any {
            let url = directory.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: url.path) { return try read(path) }
            return NSNull()
        }
        let arguments: [Any] = [
            try read("tokenizer.json"), try read("tokenizer_config.json"), try optional("chat_template.jinja"),
            try read("config.json"), try optional("generation_config.json")
        ]
        let instance = context.objectForKeyedSubscript("AxForgeTokenizer")?.invokeMethod("create", withArguments: arguments)
        try Self.check(context)
        guard let instance, !instance.isUndefined, !instance.isNull else {
            throw Failure(message: "Tokenizer module did not initialize.")
        }
        tokenizer = instance
    }

    func format(_ messages: [ModelMessage]) throws -> String {
        let input = messages.map { ["role": $0.role.rawValue, "content": $0.content] }
        return try string("format", [input])
    }

    func encode(_ text: String) throws -> [Int64] {
        try ids(call("encode", [text]))
    }

    func decode(_ tokens: [Int64]) throws -> String {
        try string("decode", [tokens])
    }

    func stopIDs() throws -> Set<Int64> {
        Set(try ids(call("stopIds", [])))
    }

    func validateCases(reference: URL) throws {
        let actual = try JSONSerialization.jsonObject(with: Data(string("cases", []).utf8))
        let expected = try JSONSerialization.jsonObject(with: Data(contentsOf: reference))
        guard let actual = actual as? NSArray, let expected = expected as? NSArray,
              actual.count == 15, expected.count == 15 else {
            throw Failure(message: "Expected 15 tokenizer comparison cases.")
        }
        for index in 0..<15 {
            guard let result = actual[index] as? NSDictionary, result.isEqual(expected[index]) else {
                throw Failure(message: "Tokenizer parity mismatch in case \(index + 1).")
            }
        }
    }

    private func call(_ method: String, _ arguments: [Any]) throws -> JSValue {
        let value = tokenizer.invokeMethod(method, withArguments: arguments)
        try Self.check(context)
        guard let value, !value.isUndefined, !value.isNull else {
            throw Failure(message: "Tokenizer returned no value for \(method).")
        }
        return value
    }

    private func string(_ method: String, _ arguments: [Any]) throws -> String {
        let value = try call(method, arguments)
        guard value.isString, let text = value.toString() else {
            throw Failure(message: "Tokenizer returned an invalid string for \(method).")
        }
        return text
    }

    private func ids(_ value: JSValue) throws -> [Int64] {
        guard value.isArray, let items = value.toArray() as? [NSNumber] else {
            throw Failure(message: "Tokenizer returned an invalid token array.")
        }
        return try items.map { number in
            let id = number.int64Value
            guard (0..<248_320).contains(id), Double(id) == number.doubleValue else {
                throw Failure(message: "Tokenizer returned an invalid vocabulary ID.")
            }
            return id
        }
    }

    private static func check(_ context: JSContext) throws {
        if let exception = context.exception {
            context.exception = nil
            throw Failure(message: exception.toString() ?? "JavaScriptCore tokenizer error.")
        }
    }
}

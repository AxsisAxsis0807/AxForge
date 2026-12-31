import Foundation

let arguments = CommandLine.arguments
guard arguments.count == 4 else { fatalError("Expected assets, script and reference paths.") }
let tokenizer = try NativeTokenizer(directory: URL(fileURLWithPath: arguments[1]),
                                    script: URL(fileURLWithPath: arguments[2]))
try tokenizer.validateCases(reference: URL(fileURLWithPath: arguments[3]))
print("15 tokenizer cases match the independent Transformers.js reference in JavaScriptCore.")

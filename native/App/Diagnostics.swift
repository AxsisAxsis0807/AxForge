import Foundation
import Metal

enum Diagnostics {
    static func run() -> String {
        let device = MTLCreateSystemDefaultDevice()
        let memory = ProcessInfo.processInfo.physicalMemory / 1048576
        return "Metal: \(device?.name ?? "Unavailable")\nPhysical device memory: \(memory) MiB\nOS: \(ProcessInfo.processInfo.operatingSystemVersionString)"
    }
}

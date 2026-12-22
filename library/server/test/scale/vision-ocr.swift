// Recognises text in page images with Apple's Vision framework (macOS only).
//   vision-ocr <out-dir> <image>...
// Writes <out-dir>/<image name>.txt for each image and prints "name seconds".
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
let out = URL(fileURLWithPath: args[1])
for path in args.dropFirst(2) {
    let url = URL(fileURLWithPath: path)
    guard let image = NSImage(contentsOf: url), let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
    let started = Date()
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    try? lines.joined(separator: "\n").write(to: out.appendingPathComponent(url.deletingPathExtension().lastPathComponent + ".txt"), atomically: true, encoding: .utf8)
    print(url.lastPathComponent, String(format: "%.3f", Date().timeIntervalSince(started)))
}

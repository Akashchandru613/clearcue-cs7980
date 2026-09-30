// Speech with known word timings, for the lip-sync benchmark and calibration (macOS only).
//
//   swiftc -O scripts/tts-marks.swift -o <bin>
//   <bin> <voice-name[:language]> <out-base> <text>   → <out-base>.wav + <out-base>.marks.json
//
// AVSpeechSynthesizer renders to buffers (at most ~12 ms each) and announces each
// word just before rendering it, so the number of samples written when a word is
// announced is that word's start (within one buffer).
import AVFoundation
import Foundation

let args = CommandLine.arguments
guard args.count == 4 else {
  print("usage: tts-marks <voice-name[:language]> <out-base> <text>")
  exit(2)
}
let voiceName = args[1], outBase = args[2], text = args[3]

final class WordListener: NSObject, AVSpeechSynthesizerDelegate {
  var onWord: ((NSRange) -> Void)?
  func speechSynthesizer(_ s: AVSpeechSynthesizer, willSpeakRangeOfSpeechString r: NSRange, utterance: AVSpeechUtterance) { onWord?(r) }
}

let listener = WordListener()
let synth = AVSpeechSynthesizer()
synth.delegate = listener
let utterance = AVSpeechUtterance(string: text)
let parts = voiceName.split(separator: ":").map(String.init)
utterance.voice = AVSpeechSynthesisVoice.speechVoices().first { $0.name == parts[0] && $0.language.hasPrefix(parts.count > 1 ? parts[1] : "en") }
guard let voice = utterance.voice else {
  print("no voice \(voiceName)")
  exit(1)
}

var samples: [Float] = []
var rate: Double = 0
var marks: [[String: Any]] = []
var finished = false
listener.onWord = { r in
  var mark: [String: Any] = ["kind": "range", "samplesSoFar": samples.count, "loc": r.location, "len": r.length]
  if let range = Range(r, in: text) { mark["text"] = String(text[range]) }
  marks.append(mark)
}
synth.write(utterance) { buffer in
  guard let pcm = buffer as? AVAudioPCMBuffer else { return }
  if pcm.frameLength == 0 {
    finished = true
    return
  }
  rate = pcm.format.sampleRate
  let n = Int(pcm.frameLength)
  if let ch = pcm.floatChannelData { samples.append(contentsOf: UnsafeBufferPointer(start: ch[0], count: n)) }
  else if let ch = pcm.int16ChannelData { samples.append(contentsOf: UnsafeBufferPointer(start: ch[0], count: n).map { Float($0) / 32768 }) }
}
// The callbacks arrive on the main run loop.
let deadline = Date().addingTimeInterval(30)
while !finished && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }

var wav = Data()
func u32(_ v: UInt32) { var x = v.littleEndian; wav.append(Data(bytes: &x, count: 4)) }
func u16(_ v: UInt16) { var x = v.littleEndian; wav.append(Data(bytes: &x, count: 2)) }
let sr = UInt32(rate)
wav.append("RIFF".data(using: .ascii)!); u32(UInt32(36 + samples.count * 2)); wav.append("WAVE".data(using: .ascii)!)
wav.append("fmt ".data(using: .ascii)!); u32(16); u16(1); u16(1); u32(sr); u32(sr * 2); u16(2); u16(16)
wav.append("data".data(using: .ascii)!); u32(UInt32(samples.count * 2))
for s in samples { u16(UInt16(bitPattern: Int16(max(-1, min(1, s)) * 32767))) }
try! wav.write(to: URL(fileURLWithPath: outBase + ".wav"))
let json = try! JSONSerialization.data(withJSONObject: ["rate": rate, "samples": samples.count, "voice": voice.identifier, "marks": marks], options: [.prettyPrinted])
try! json.write(to: URL(fileURLWithPath: outBase + ".marks.json"))
print("\(outBase): \(samples.count) samples at \(Int(rate)) Hz, \(marks.count) words, \(voice.identifier)")

import Foundation
import AVFoundation
import Speech

#if compiler(>=6.2)
@available(macOS 26.0, *)
private struct TimedWord {
    var text: String
    let range: CMTimeRange?
}

@available(macOS 26.0, *)
private func hearsToken(in file: AVAudioFile, range: CMTimeRange, locale: Locale) async throws -> Bool {
    // The transport supplies 16 kHz mono PCM. Give the English recognizer the
    // same samples, with quiet at each end so it can finalize a single word.
    let rate = file.processingFormat.sampleRate
    guard rate == 16_000, file.processingFormat.channelCount == 1,
          range.start.seconds.isFinite, (0.1...1.7).contains(range.duration.seconds) else { return false }
    let start = max(0, AVAudioFramePosition(range.start.seconds * rate))
    let length = min(file.length - start, AVAudioFramePosition(range.duration.seconds * rate))
    guard length > 0 else { return false }
    let count = AVAudioFrameCount(length)
    let lead: AVAudioFrameCount = 3_200, tail: AVAudioFrameCount = 11_200
    guard let word = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: count),
          let clip = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: lead + count + tail),
          let source = word.int16ChannelData?[0], let destination = clip.int16ChannelData?[0]
    else { return false }
    file.framePosition = start
    try file.read(into: word, frameCount: count)
    clip.frameLength = lead + word.frameLength + tail
    destination.update(repeating: 0, count: Int(clip.frameLength))
    destination.advanced(by: Int(lead)).update(from: source, count: Int(word.frameLength))
    let recognizer = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
    let analyzer = SpeechAnalyzer(modules: [recognizer])
    let input = AsyncStream<AnalyzerInput> { stream in
        stream.yield(AnalyzerInput(buffer: clip))
        stream.finish()
    }
    let result = Task {
        var text = ""
        for try await part in recognizer.results where part.isFinal {
            text += String(part.text.characters)
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased()
    }
    defer { result.cancel() }
    guard let end = try await analyzer.analyzeSequence(input) else {
        await analyzer.cancelAndFinishNow()
        return false
    }
    try await analyzer.finalizeAndFinish(through: end)
    return try await result.value == "token"
}

@available(macOS 26.0, *)
private func resolveMixedSpeech(_ words: [TimedWord], audioURL: URL) async -> String {
    var result = words.map(\.text)
    let candidates = words.indices.filter { index in
        let word = words[index].text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard words[index].range != nil, word != "token",
              word.range(of: #"^[a-z]{2,12}$"#, options: .regularExpression) != nil
        else { return false }
        let before = words[..<index].suffix(8).map(\.text).joined().trimmingCharacters(in: .whitespaces)
        let after = words[(index + 1)...].prefix(4).map(\.text).joined().trimmingCharacters(in: .whitespaces)
        return before.range(of: #"(消耗|修耗|剩余|修复|修好|刷新)(了?(多少|几个|一些|的)?)$"#, options: .regularExpression) != nil ||
            after.hasPrefix("过期") || after.hasPrefix("用量")
    }
    guard !candidates.isEmpty,
          let english = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")),
          await DictationTranscriber.installedLocales.contains(english),
          let file = try? AVAudioFile(forReading: audioURL, commonFormat: .pcmFormatInt16, interleaved: false)
    else { return result.joined() }
    // Bound extra work per nine-second clip. Leave the primary transcript in
    // place whenever local English acoustics do not corroborate the correction.
    for index in candidates.prefix(2) {
        if let range = words[index].range, (try? await hearsToken(in: file, range: range, locale: english)) == true {
            let raw = words[index].text.trimmingCharacters(in: .whitespacesAndNewlines)
            result[index] = words[index].text.replacingOccurrences(of: raw, with: "token")
        }
    }
    return result.joined()
}
#endif

@main
struct CopilotTranscribe {
    static func main() async {
        guard CommandLine.arguments.count == 2 else { exit(2) }
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            guard SpeechTranscriber.isAvailable,
                  let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "zh-CN"))
            else { exit(3) }
            let recognizer = SpeechTranscriber(locale: locale, transcriptionOptions: [],
                                              reportingOptions: [], attributeOptions: [.audioTimeRange])
            guard await SpeechTranscriber.installedLocales.contains(locale) else { exit(4) }
            do {
                let url = URL(fileURLWithPath: CommandLine.arguments[1])
                let audio = try AVAudioFile(forReading: url)
                let analyzer = SpeechAnalyzer(modules: [recognizer])
                let context = AnalysisContext()
                context.contextualStrings[.general] = ["云舱", "小舱", "Clouie", "云舱小镇", "办公室", "会话", "协作楼", "Cloustra",
                    "Codex", "DeepSeek", "token", "消耗 token", "token 用量", "修复 token"]
                try? await analyzer.setContext(context)
                let transcript = Task {
                    var words: [TimedWord] = []
                    for try await result in recognizer.results where result.isFinal {
                        for run in result.text.runs {
                            words.append(TimedWord(text: String(result.text[run.range].characters), range: run.audioTimeRange))
                        }
                    }
                    return words
                }
                try await analyzer.start(inputAudioFile: audio, finishAfterFile: true)
                print(await resolveMixedSpeech(try await transcript.value, audioURL: url))
                return
            } catch { exit(5) }
        }
        #endif
        exit(3)
    }
}

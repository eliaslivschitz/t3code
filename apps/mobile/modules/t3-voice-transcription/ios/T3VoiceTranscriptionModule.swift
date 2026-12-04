import AudioToolbox
import ExpoModulesCore
import Foundation
import UIKit

public class T3VoiceTranscriptionModule: Module {
  private let duplex = LiveDuplexAudio()

  public func definition() -> ModuleDefinition {
    Name("T3VoiceTranscription")
    Events("onLiveDuplexAudioFrame", "onLiveDuplexAudioEnded")

    Function("isLiveDuplexAudioAvailable") { true }

    AsyncFunction("prepareLiveDuplexAudio") { try self.duplex.prepare() }.runOnQueue(duplex.queue)
    AsyncFunction("startLiveDuplexAudio") {
      try self.duplex.start(
        emit: { [weak self] frame in
          self?.sendEvent("onLiveDuplexAudioFrame", ["pcmBase64": frame])
        },
        onEnded: { [weak self] reason in
          self?.sendEvent("onLiveDuplexAudioEnded", ["reason": reason])
        }
      )
    }.runOnQueue(duplex.queue)
    AsyncFunction("writeLiveDuplexAudio") { (pcm: String) in
      try self.duplex.write(pcm)
    }.runOnQueue(duplex.queue)
    AsyncFunction("flushLiveDuplexAudio") { self.duplex.flush() }.runOnQueue(duplex.queue)
    AsyncFunction("stopLiveDuplexAudio") { self.duplex.stop() }.runOnQueue(duplex.queue)

    AsyncFunction("captureLiveScreenFrameAsync") { (maxDimension: Int, quality: Int) async -> String? in
      let image = await MainActor.run { () -> UIImage? in
        guard maxDimension > 0, let window = self.appContext?.utilities?.currentViewController()?.viewIfLoaded?.window,
              let scene = window.windowScene, scene.activationState == .foregroundActive,
              let keyWindow = scene.keyWindow else { return nil }
        let bounds = keyWindow.bounds
        guard bounds.width > 0, bounds.height > 0 else { return nil }
        let scale = min(scene.screen.scale, CGFloat(maxDimension) / max(bounds.width, bounds.height))
        let size = CGSize(width: max(1, floor(bounds.width * scale)), height: max(1, floor(bounds.height * scale)))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        var drawn = false
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
          context.cgContext.scaleBy(x: size.width / bounds.width, y: size.height / bounds.height)
          drawn = keyWindow.drawHierarchy(in: bounds, afterScreenUpdates: false)
        }
        return drawn ? image : nil
      }
      return image?.jpegData(compressionQuality: CGFloat(min(100, max(0, quality))) / 100)?.base64EncodedString()
    }

    OnDestroy {
      self.duplex.queue.sync { self.duplex.stop() }
    }

    Function("isAppleSpeechAvailable") {
      if #available(iOS 26, *) { return AppleSpeechEngine.isAvailable }
      return false
    }

    AsyncFunction("prepareAppleSpeech") { (locale: String) async throws -> String? in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      do {
        return try await AppleSpeechEngine.prepare(locale)
      } catch AppleSpeechEngine.Failure.unsupportedLocale {
        return nil
      }
    }

    AsyncFunction("transcribeWithAppleSpeech") { (uri: URL, locale: String) async throws -> String in
      guard #available(iOS 26, *) else { throw CocoaError(.featureUnsupported) }
      return try await AppleSpeechEngine.transcribe(locale, file: uri)
    }

    AsyncFunction("decodeRecording") { (uri: URL) throws -> Data in
      guard uri.isFileURL else { throw CocoaError(.fileReadUnsupportedScheme) }
      var opened: ExtAudioFileRef?
      try check(ExtAudioFileOpenURL(uri as CFURL, &opened))
      guard let file = opened else { throw CocoaError(.fileReadCorruptFile) }
      defer { ExtAudioFileDispose(file) }
      var format = AudioStreamBasicDescription(
        mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
        mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
      let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try check(ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format))
      var pcm = Data()
      var chunk = [Int16](repeating: 0, count: 8192)
      try chunk.withUnsafeMutableBytes { bytes in
        while true {
          var frames = UInt32(bytes.count / 2)
          var buffers = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
            mNumberChannels: 1, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
          try check(ExtAudioFileRead(file, &frames, &buffers))
          if frames == 0 { break }
          let count = Int(frames) * 2
          guard pcm.count + count <= 16_000 * 2 * 301 else { throw CocoaError(.fileReadTooLarge) }
          pcm.append(contentsOf: bytes.prefix(count))
        }
      }
      guard !pcm.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
      return pcm
    }
  }
}

private func check(_ status: OSStatus) throws {
  guard status == noErr else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
}

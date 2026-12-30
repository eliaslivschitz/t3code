import AVFoundation
import Foundation

final class LiveDuplexAudio {
  let queue = DispatchQueue(label: "com.t3tools.voice.duplex", qos: .userInitiated)
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var previousSession: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var tapInstalled = false
  private var sender: Task<Void, Never>?
  private var frames: AsyncStream<Data>.Continuation?
  private var queuedFrames = 0
  private var generation = 0
  private var captureRate = 16_000
  private var observers: [NSObjectProtocol] = []
  private var onEnded: ((String) -> Void)?
  private let playbackFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!

  func prepare(sampleRate: Int = 16_000) throws {
    if engine != nil {
      if captureRate == sampleRate { return }
      stop()
    }
    captureRate = sampleRate
    guard AVAudioApplication.shared.recordPermission == .granted else {
      throw CocoaError(.userCancelled)
    }
    let session = AVAudioSession.sharedInstance()
    previousSession = (session.category, session.mode, session.categoryOptions)
    do {
      try session.setCategory(.playAndRecord, mode: .voiceChat,
                              options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
      try session.setActive(true)
      let engine = AVAudioEngine()
      self.engine = engine
      try engine.inputNode.setVoiceProcessingEnabled(true)
      let player = AVAudioPlayerNode()
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: playbackFormat)
      self.player = player
    } catch {
      stop()
      throw error
    }
  }

  func start(emit: @escaping (String, Int) -> Void, onEnded: @escaping (String) -> Void) throws {
    if tapInstalled {
      if engine?.isRunning == true { return }
      stop()
    }
    try prepare(sampleRate: captureRate)
    guard let engine, let player, !engine.isRunning else { return }
    self.onEnded = onEnded
    let center = NotificationCenter.default
    let interruptionObserver = center.addObserver(
      forName: AVAudioSession.interruptionNotification,
      object: AVAudioSession.sharedInstance(),
      queue: nil
    ) { [weak self] notification in
      guard let typeRaw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            AVAudioSession.InterruptionType(rawValue: typeRaw) == .began else { return }
      self?.handleUnexpectedStop("interrupted")
    }
    let configObserver = center.addObserver(
      forName: .AVAudioEngineConfigurationChange,
      object: engine,
      queue: nil
    ) { [weak self] _ in
      self?.handleUnexpectedStop("route-changed")
    }
    observers = [interruptionObserver, configObserver]
    do {
      let input = engine.inputNode
      let rate = captureRate
      let frameBytes = rate / 50 * 2
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0,
            let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(rate),
                                    channels: 1, interleaved: false),
            let converter = AVAudioConverter(from: format, to: pcm) else {
        throw CocoaError(.featureUnsupported)
      }
      converter.channelMap = [0]
      let (stream, continuation) = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingNewest(8))
      frames = continuation
      sender = Task {
        for await frame in stream {
          guard !Task.isCancelled else { break }
          emit(frame.base64EncodedString(), rate)
        }
      }
      var pending = Data()
      input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 50), format: format) { buffer, _ in
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * Double(rate) / format.sampleRate)) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: capacity) else { return }
        var supplied = false
        let status = converter.convert(to: output, error: nil) { _, inputStatus in
          if supplied {
            inputStatus.pointee = .noDataNow
            return nil
          }
          supplied = true
          inputStatus.pointee = .haveData
          return buffer
        }
        guard status != .error, let samples = output.int16ChannelData?[0] else { return }
        pending.append(UnsafeRawPointer(samples).assumingMemoryBound(to: UInt8.self),
                       count: Int(output.frameLength) * 2)
        while pending.count >= frameBytes {
          continuation.yield(pending.prefix(frameBytes))
          pending.removeFirst(frameBytes)
        }
      }
      tapInstalled = true
      engine.prepare()
      try engine.start()
      player.play()
    } catch {
      stop()
      throw error
    }
  }

  func write(_ encoded: String) throws {
    guard let player, engine?.isRunning == true else { return }
    guard let data = Data(base64Encoded: encoded), data.count.isMultiple(of: 2) else {
      throw CocoaError(.fileReadCorruptFile)
    }
    // Keep at most three seconds queued when the server sends faster than the output route plays.
    let samples = data.suffix(3 * 24_000 * 2)
    let count = samples.count / 2
    guard count > 0,
          let buffer = AVAudioPCMBuffer(pcmFormat: playbackFormat, frameCapacity: AVAudioFrameCount(count)),
          let output = buffer.floatChannelData?[0] else { return }
    if queuedFrames + count > 3 * 24_000 { flush() }
    samples.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
      for i in 0..<count {
        output[i] = Float(bytes.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
      }
    }
    buffer.frameLength = AVAudioFrameCount(count)
    queuedFrames += count
    let epoch = generation
    player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
      self?.queue.async { [weak self] in
        guard let self, epoch == self.generation else { return }
        self.queuedFrames -= count
      }
    }
  }

  func flush() {
    generation += 1
    queuedFrames = 0
    player?.stop()
    if engine?.isRunning == true { player?.play() }
  }

  private func handleUnexpectedStop(_ reason: String) {
    queue.async { [weak self] in
      guard let self, self.engine != nil else { return }
      let notify = self.onEnded
      self.stop()
      notify?(reason)
    }
  }

  func stop() {
    onEnded = nil
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
    observers.removeAll()
    sender?.cancel()
    frames?.finish()
    sender = nil
    frames = nil
    if tapInstalled {
      engine?.inputNode.removeTap(onBus: 0)
      tapInstalled = false
    }
    generation += 1
    queuedFrames = 0
    player?.stop()
    engine?.stop()
    player = nil
    engine = nil
    if let (category, mode, options) = previousSession {
      let session = AVAudioSession.sharedInstance()
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      try? session.setCategory(category, mode: mode, options: options)
      previousSession = nil
    }
  }
}

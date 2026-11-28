const TARGET_SAMPLE_RATE = 16000;

function floatToInt16Base64(floatSamples: Float32Array, inputSampleRate: number): { base64: string; rms: number } {
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.floor(floatSamples.length / ratio));
  const int16 = new Int16Array(outputLength);

  let sumSq = 0;
  for (let i = 0; i < outputLength; i++) {
    const srcIdx = Math.min(floatSamples.length - 1, Math.floor(i * ratio));
    const sample = Math.max(-1, Math.min(1, floatSamples[srcIdx]));
    sumSq += sample * sample;
    int16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  const rms = Math.min(1, Math.sqrt(sumSq / outputLength) * 2.5);
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return { base64: btoa(binary), rms };
}

function base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

class PttAudioEngine {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private nextPlayTime = 0;
  private captureStream: MediaStream | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private muteMonitorNode: GainNode | null = null;
  private keepaliveNode: AudioBufferSourceNode | null = null;
  private keepaliveGain: GainNode | null = null;
  private volume = 0.9;
  private speakerMuted = false;

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.speakerMuted ? 0 : this.volume;
      this.gainNode.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.speakerMuted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setSpeakerMuted(muted: boolean) {
    this.speakerMuted = muted;
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setBackgroundKeepalive(enabled: boolean) {
    if (!enabled) {
      if (this.keepaliveNode) {
        try {
          this.keepaliveNode.stop();
          this.keepaliveNode.disconnect();
        } catch {
          // ignore
        }
        this.keepaliveNode = null;
      }
      if (this.keepaliveGain) {
        this.keepaliveGain.disconnect();
        this.keepaliveGain = null;
      }
      return;
    }

    const ctx = this.ensureContext();
    if (this.keepaliveNode) return;

    // Ultra-quiet 1-second silent loop keeps browser/Android audio session active across app switches
    const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    data[0] = 0.00001;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    this.keepaliveNode = src;
    this.keepaliveGain = gain;
  }

  playTone(kind: 'tx_start' | 'roger' | 'busy' | 'rx_start') {
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.connect(env);
    env.connect(this.gainNode || ctx.destination);

    if (kind === 'tx_start') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1180, now + 0.07);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.14, now + 0.015);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.start(now);
      osc.stop(now + 0.095);
    } else if (kind === 'roger') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1100, now);
      osc.frequency.setValueAtTime(820, now + 0.06);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.12, now + 0.01);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.145);
    } else if (kind === 'rx_start') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.09, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.start(now);
      osc.stop(now + 0.075);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(260, now);
      osc.frequency.setValueAtTime(210, now + 0.09);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.12, now + 0.015);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      osc.start(now);
      osc.stop(now + 0.2);
    }
  }

  async startCapture(
    onChunk: (pcmBase64: string, sampleRate: number, rms: number) => void,
    deviceId?: string
  ): Promise<void> {
    const ctx = this.ensureContext();
    await this.stopCapture();

    const constraints: MediaStreamConstraints = {
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    this.captureStream = stream;
    const source = ctx.createMediaStreamSource(stream);
    this.captureSource = source;

    const processor = ctx.createScriptProcessor(4096, 1, 1);
    this.processorNode = processor;

    const muteMonitor = ctx.createGain();
    muteMonitor.gain.value = 0;
    this.muteMonitorNode = muteMonitor;

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const { base64, rms } = floatToInt16Base64(input, ctx.sampleRate);
      onChunk(base64, TARGET_SAMPLE_RATE, rms);
    };

    source.connect(processor);
    processor.connect(muteMonitor);
    muteMonitor.connect(ctx.destination);
  }

  async stopCapture(): Promise<void> {
    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      this.processorNode.disconnect();
      this.processorNode = null;
    }
    if (this.captureSource) {
      this.captureSource.disconnect();
      this.captureSource = null;
    }
    if (this.muteMonitorNode) {
      this.muteMonitorNode.disconnect();
      this.muteMonitorNode = null;
    }
    if (this.captureStream) {
      for (const track of this.captureStream.getTracks()) {
        track.stop();
      }
      this.captureStream = null;
    }
  }

  enqueueIncomingPcm(pcmBase64: string, sampleRate: number) {
    const ctx = this.ensureContext();
    const samples = base64ToFloat32(pcmBase64);
    if (samples.length === 0) return;

    const rate = sampleRate || TARGET_SAMPLE_RATE;
    const audioBuffer = ctx.createBuffer(1, samples.length, rate);
    audioBuffer.getChannelData(0).set(samples);

    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(this.gainNode || ctx.destination);

    const now = ctx.currentTime;
    if (this.nextPlayTime < now || this.nextPlayTime - now > 0.45) {
      this.nextPlayTime = now + 0.03;
    }
    src.start(this.nextPlayTime);
    this.nextPlayTime += audioBuffer.duration;
  }
}

export const pttAudioEngine = new PttAudioEngine();

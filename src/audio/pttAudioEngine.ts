const TARGET_SAMPLE_RATE = 16000;

function downsampleToInt16Base64(
  floatSamples: Float32Array,
  inputSampleRate: number
): { base64: string; int16: Int16Array; rms: number } {
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.floor(floatSamples.length / ratio));
  const int16 = new Int16Array(outputLength);

  let sumSq = 0;
  for (let i = 0; i < outputLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(floatSamples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let acc = 0;
    for (let j = start; j < end; j++) {
      acc += floatSamples[j];
    }
    const sample = Math.max(-1, Math.min(1, acc / (end - start)));
    sumSq += sample * sample;
    int16[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  const rms = Math.min(1, Math.sqrt(sumSq / outputLength) * 3.0);
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return { base64: btoa(binary), int16, rms };
}

export function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

export function createWavBlobUrlFromChunks(chunks: Int16Array[], sampleRate = TARGET_SAMPLE_RATE): string | null {
  const totalSamples = chunks.reduce((sum, c) => sum + c.length, 0);
  if (totalSamples < 800) return null;

  const dataSize = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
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
  private volume = 0.95;
  private speakerMuted = false;
  private isGatedOpen = false;
  private chunkCallback: ((pcmBase64: string, int16: Int16Array, sampleRate: number, rms: number) => void) | null = null;

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

  isMicReady(): boolean {
    return Boolean(this.captureStream && this.captureStream.active && this.processorNode);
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
      osc.frequency.setValueAtTime(860, now);
      osc.frequency.exponentialRampToValueAtTime(1320, now + 0.045);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.01);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.start(now);
      osc.stop(now + 0.07);
    } else if (kind === 'roger') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1080, now);
      osc.frequency.setValueAtTime(790, now + 0.055);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.13, now + 0.01);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.start(now);
      osc.stop(now + 0.135);
    } else if (kind === 'rx_start') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.04);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.1, now + 0.01);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      osc.start(now);
      osc.stop(now + 0.065);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(250, now);
      osc.frequency.setValueAtTime(195, now + 0.085);
      env.gain.setValueAtTime(0.001, now);
      env.gain.linearRampToValueAtTime(0.12, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now);
      osc.stop(now + 0.19);
    }
  }

  async armMicrophone(
    onChunk: (pcmBase64: string, int16: Int16Array, sampleRate: number, rms: number) => void
  ): Promise<void> {
    this.chunkCallback = onChunk;
    const ctx = this.ensureContext();
    if (this.isMicReady()) return;

    await this.releaseMicrophone();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });

    this.captureStream = stream;
    const source = ctx.createMediaStreamSource(stream);
    this.captureSource = source;

    const processor = ctx.createScriptProcessor(2048, 1, 1);
    this.processorNode = processor;

    const muteMonitor = ctx.createGain();
    muteMonitor.gain.value = 0;
    this.muteMonitorNode = muteMonitor;

    processor.onaudioprocess = (event) => {
      if (!this.isGatedOpen || !this.chunkCallback) return;
      const input = event.inputBuffer.getChannelData(0);
      const { base64, int16, rms } = downsampleToInt16Base64(input, ctx.sampleRate);
      this.chunkCallback(base64, int16, TARGET_SAMPLE_RATE, rms);
    };

    source.connect(processor);
    processor.connect(muteMonitor);
    muteMonitor.connect(ctx.destination);
  }

  setTransmitting(active: boolean) {
    this.isGatedOpen = active;
  }

  async releaseMicrophone(): Promise<void> {
    this.isGatedOpen = false;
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
    const int16 = base64ToInt16(pcmBase64);
    if (int16.length === 0) return;

    const float32 = new Float32Array(int16.length);
    const fadeSamples = Math.min(40, Math.floor(int16.length / 4));
    for (let i = 0; i < int16.length; i++) {
      let s = int16[i] / 0x8000;
      if (i < fadeSamples) {
        s *= i / fadeSamples;
      } else if (i >= int16.length - fadeSamples) {
        s *= (int16.length - 1 - i) / fadeSamples;
      }
      float32[i] = s;
    }

    const rate = sampleRate || TARGET_SAMPLE_RATE;
    const audioBuffer = ctx.createBuffer(1, float32.length, rate);
    audioBuffer.getChannelData(0).set(float32);

    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(this.gainNode || ctx.destination);

    const now = ctx.currentTime;
    if (this.nextPlayTime < now || this.nextPlayTime - now > 0.35) {
      this.nextPlayTime = now + 0.025;
    }
    src.start(this.nextPlayTime);
    this.nextPlayTime += audioBuffer.duration;
  }
}

export const pttAudioEngine = new PttAudioEngine();

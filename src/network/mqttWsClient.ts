// Lightweight zero-dependency MQTT v3.1.1 client over WebSocket (QoS 0)
// Works identically in Browser PWA, ChromeOS, Electron, and Capacitor Android WebView.

type MessageHandler = (topic: string, payload: string) => void;

const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

function encodeVarInt(num: number): number[] {
  const bytes: number[] = [];
  let x = num;
  do {
    let d = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) d |= 0x80;
    bytes.push(d);
  } while (x > 0);
  return bytes;
}

function encodeUtf8String(str: string): Uint8Array<ArrayBuffer> {
  const utf8 = new TextEncoder().encode(str);
  const out = new Uint8Array(new ArrayBuffer(2 + utf8.length));
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export class MqttWsClient {
  private ws: WebSocket | null = null;
  private rxBuffer: Uint8Array = new Uint8Array(0);
  private packetId = 1;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private closed = false;
  private brokerIndex = 0;
  private clientId: string;
  private subscriptions = new Set<string>();

  onConnect?: () => void;
  onDisconnect?: () => void;
  onMessage?: MessageHandler;

  constructor(clientId: string) {
    this.clientId = clientId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 22) || `vl_${Date.now()}`;
  }

  connect() {
    this.closed = false;
    this.openSocket();
  }

  disconnect() {
    this.closed = true;
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  subscribe(topic: string) {
    this.subscriptions.add(topic);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSubscribe(topic);
    }
  }

  unsubscribe(topic: string) {
    this.subscriptions.delete(topic);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const pid = this.nextPacketId();
      const topicBytes = encodeUtf8String(topic);
      const body = concatBytes(new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]), topicBytes);
      const header = new Uint8Array([0xa2, ...encodeVarInt(body.length)]);
      this.ws.send(concatBytes(header, body));
    }
  }

  publish(topic: string, payload: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const topicBytes = encodeUtf8String(topic);
    const payloadBytes = new TextEncoder().encode(payload);
    const remLen = topicBytes.length + payloadBytes.length;
    const header = new Uint8Array([0x30, ...encodeVarInt(remLen)]);
    this.ws.send(concatBytes(header, topicBytes, payloadBytes));
  }

  private nextPacketId(): number {
    this.packetId = (this.packetId % 65534) + 1;
    return this.packetId;
  }

  private openSocket() {
    if (this.closed) return;
    const url = BROKERS[this.brokerIndex % BROKERS.length];
    const ws = new WebSocket(url, ['mqtt']);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.rxBuffer = new Uint8Array(0);

    const handshakeTimeout = window.setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) {
        ws.close();
      }
    }, 5000);

    ws.onopen = () => {
      window.clearTimeout(handshakeTimeout);
      this.sendConnect();
    };

    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const chunk = new Uint8Array(ev.data);
      this.rxBuffer = concatBytes(this.rxBuffer, chunk);
      this.drainBuffer();
    };

    ws.onclose = () => {
      window.clearTimeout(handshakeTimeout);
      if (this.pingTimer) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.onDisconnect?.();
      if (!this.closed) {
        this.brokerIndex += 1;
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), 1500);
      }
    };

    ws.onerror = () => {
      // handled in onclose
    };
  }

  private sendConnect() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const protoName = encodeUtf8String('MQTT');
    const levelFlagsKeepalive = new Uint8Array([
      0x04, // MQTT 3.1.1
      0x02, // Clean session
      0x00,
      0x1e, // KeepAlive 30s
    ]);
    const clientBytes = encodeUtf8String(this.clientId);
    const body = concatBytes(protoName, levelFlagsKeepalive, clientBytes);
    const header = new Uint8Array([0x10, ...encodeVarInt(body.length)]);
    this.ws.send(concatBytes(header, body));
  }

  private sendSubscribe(topic: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.nextPacketId();
    const topicBytes = encodeUtf8String(topic);
    const body = concatBytes(
      new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]),
      topicBytes,
      new Uint8Array([0x00]) // QoS 0
    );
    const header = new Uint8Array([0x82, ...encodeVarInt(body.length)]);
    this.ws.send(concatBytes(header, body));
  }

  private drainBuffer() {
    while (this.rxBuffer.length >= 2) {
      let multiplier = 1;
      let remLen = 0;
      let pos = 1;
      let completeHeader = false;

      while (pos < this.rxBuffer.length) {
        const byte = this.rxBuffer[pos];
        remLen += (byte & 0x7f) * multiplier;
        pos += 1;
        if ((byte & 0x80) === 0) {
          completeHeader = true;
          break;
        }
        multiplier *= 128;
        if (pos > 4) return;
      }

      if (!completeHeader || this.rxBuffer.length < pos + remLen) {
        return;
      }

      const firstByte = this.rxBuffer[0];
      const packetType = (firstByte >> 4) & 0x0f;
      const body = this.rxBuffer.slice(pos, pos + remLen);
      this.rxBuffer = this.rxBuffer.slice(pos + remLen);

      if (packetType === 2) {
        // CONNACK
        if (body[1] === 0) {
          for (const topic of this.subscriptions) {
            this.sendSubscribe(topic);
          }
          this.pingTimer = window.setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(new Uint8Array([0xc0, 0x00]));
            }
          }, 20000);
          this.onConnect?.();
        }
      } else if (packetType === 3) {
        // PUBLISH
        if (body.length < 2) continue;
        const topicLen = (body[0] << 8) | body[1];
        if (2 + topicLen > body.length) continue;
        const topic = new TextDecoder().decode(body.slice(2, 2 + topicLen));
        const qos = (firstByte >> 1) & 0x03;
        const payloadOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
        const payload = new TextDecoder().decode(body.slice(payloadOffset));
        this.onMessage?.(topic, payload);
      }
    }
  }
}

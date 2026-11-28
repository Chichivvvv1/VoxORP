import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ChannelSummary,
  ClientToServerMessage,
  PeerInfo,
  PlatformKind,
  ServerToClientMessage,
  VoiceClipMeta,
} from './src/types/ptt.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

interface ChannelRecord {
  id: string;
  name: string;
  frequency: string;
  description: string;
  activeSpeakerId: string | null;
  activeSpeakerName: string | null;
  clips: VoiceClipMeta[];
}

interface ClientSession {
  ws: WebSocket;
  userId: string;
  displayName: string;
  channelId: string;
  platform: PlatformKind;
  joinedAt: number;
  activeChunks: Buffer[];
  activeSampleRate: number;
  txStartTime: number;
}

const channels = new Map<string, ChannelRecord>([
  [
    'general',
    {
      id: 'general',
      name: 'Canal Général',
      frequency: '146.520',
      description: 'Fréquence ouverte pour toute l’équipe',
      activeSpeakerId: null,
      activeSpeakerName: null,
      clips: [],
    },
  ],
  [
    'alpha',
    {
      id: 'alpha',
      name: 'Équipe Alpha',
      frequency: '446.006',
      description: 'Coordination terrain et interventions',
      activeSpeakerId: null,
      activeSpeakerName: null,
      clips: [],
    },
  ],
  [
    'route',
    {
      id: 'route',
      name: 'Route & Logistique',
      frequency: '27.185',
      description: 'Convoi, trajets et alertes trafic',
      activeSpeakerId: null,
      activeSpeakerName: null,
      clips: [],
    },
  ],
]);

const sessions = new Map<WebSocket, ClientSession>();
const clipAudioStore = new Map<string, { wavBuffer: Buffer; createdAt: number }>();
const MAX_CLIPS_PER_CHANNEL = 25;
const MAX_STORED_CLIPS_TOTAL = 150;

function encodeWavFromPcm16(pcmBuffer: Buffer, sampleRate: number): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function getChannelSummaries(): ChannelSummary[] {
  const counts = new Map<string, number>();
  for (const s of sessions.values()) {
    counts.set(s.channelId, (counts.get(s.channelId) || 0) + 1);
  }
  return Array.from(channels.values()).map((ch) => ({
    id: ch.id,
    name: ch.name,
    frequency: ch.frequency,
    description: ch.description,
    memberCount: counts.get(ch.id) || 0,
    activeSpeakerId: ch.activeSpeakerId,
    activeSpeakerName: ch.activeSpeakerName,
  }));
}

function getChannelPeers(channelId: string): PeerInfo[] {
  const ch = channels.get(channelId);
  const peers: PeerInfo[] = [];
  for (const s of sessions.values()) {
    if (s.channelId === channelId) {
      peers.push({
        userId: s.userId,
        displayName: s.displayName,
        channelId: s.channelId,
        platform: s.platform,
        isSpeaking: ch?.activeSpeakerId === s.userId,
        joinedAt: s.joinedAt,
      });
    }
  }
  return peers;
}

function sendJson(ws: WebSocket, msg: ServerToClientMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcastAll(msg: ServerToClientMessage) {
  const raw = JSON.stringify(msg);
  for (const s of sessions.values()) {
    if (s.ws.readyState === WebSocket.OPEN) {
      s.ws.send(raw);
    }
  }
}

function broadcastToChannel(channelId: string, msg: ServerToClientMessage, excludeWs?: WebSocket) {
  const raw = JSON.stringify(msg);
  for (const s of sessions.values()) {
    if (s.channelId === channelId && s.ws !== excludeWs && s.ws.readyState === WebSocket.OPEN) {
      s.ws.send(raw);
    }
  }
}

function finalizeActiveSpeaker(session: ClientSession, explicitDurationMs?: number) {
  const ch = channels.get(session.channelId);
  if (!ch || ch.activeSpeakerId !== session.userId) {
    session.activeChunks = [];
    return;
  }

  ch.activeSpeakerId = null;
  ch.activeSpeakerName = null;

  broadcastToChannel(session.channelId, {
    type: 'ptt:speaker',
    channelId: session.channelId,
    speakerId: null,
    speakerName: null,
  });
  broadcastToChannel(session.channelId, {
    type: 'peers:update',
    channelId: session.channelId,
    peers: getChannelPeers(session.channelId),
  });
  broadcastAll({ type: 'channels:update', channels: getChannelSummaries() });

  if (session.activeChunks.length > 0) {
    const pcmBuffer = Buffer.concat(session.activeChunks);
    session.activeChunks = [];
    const durationMs =
      explicitDurationMs && explicitDurationMs > 0
        ? explicitDurationMs
        : Math.max(250, Date.now() - session.txStartTime);

    if (pcmBuffer.length >= 1600) {
      const clipId = `clip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const wavBuffer = encodeWavFromPcm16(pcmBuffer, session.activeSampleRate || 16000);
      clipAudioStore.set(clipId, { wavBuffer, createdAt: Date.now() });

      // Prune global clip audio store if over limit
      if (clipAudioStore.size > MAX_STORED_CLIPS_TOTAL) {
        const oldestKey = clipAudioStore.keys().next().value;
        if (oldestKey) clipAudioStore.delete(oldestKey);
      }

      const clipMeta: VoiceClipMeta = {
        id: clipId,
        channelId: session.channelId,
        senderId: session.userId,
        senderName: session.displayName,
        durationMs,
        createdAt: Date.now(),
        audioUrl: `/api/clips/${clipId}.wav`,
      };

      ch.clips.unshift(clipMeta);
      if (ch.clips.length > MAX_CLIPS_PER_CHANNEL) {
        const removed = ch.clips.pop();
        if (removed) clipAudioStore.delete(removed.id);
      }

      broadcastToChannel(session.channelId, {
        type: 'clip:added',
        clip: clipMeta,
      });
    }
  } else {
    session.activeChunks = [];
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      activeClients: sessions.size,
      channels: channels.size,
      timestamp: Date.now(),
    });
  });

  app.get('/api/clips/:clipId.wav', (req, res) => {
    const rawId = String(req.params.clipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const record = clipAudioStore.get(rawId);
    if (!record) {
      res.status(404).json({ error: 'Clip audio introuvable ou expiré' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Content-Length', record.wavBuffer.length);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(record.wavBuffer);
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.on('message', (rawData) => {
      let msg: ClientToServerMessage;
      try {
        msg = JSON.parse(rawData.toString()) as ClientToServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', serverTime: Date.now() });
        return;
      }

      if (msg.type === 'auth:join') {
        const targetChannel = channels.has(msg.channelId) ? msg.channelId : 'general';
        const cleanName = (msg.displayName || 'Opérateur').trim().slice(0, 28) || 'Opérateur';
        const cleanUserId = (msg.userId || `usr_${Math.random().toString(36).slice(2, 9)}`).slice(0, 48);

        const session: ClientSession = {
          ws,
          userId: cleanUserId,
          displayName: cleanName,
          channelId: targetChannel,
          platform: msg.platform || 'web',
          joinedAt: Date.now(),
          activeChunks: [],
          activeSampleRate: 16000,
          txStartTime: 0,
        };
        sessions.set(ws, session);

        const ch = channels.get(targetChannel)!;
        sendJson(ws, {
          type: 'state:init',
          userId: cleanUserId,
          channels: getChannelSummaries(),
          activeChannelId: targetChannel,
          peers: getChannelPeers(targetChannel),
          clips: ch.clips,
        });

        broadcastAll({ type: 'channels:update', channels: getChannelSummaries() });
        broadcastToChannel(targetChannel, {
          type: 'peers:update',
          channelId: targetChannel,
          peers: getChannelPeers(targetChannel),
        });
        return;
      }

      const session = sessions.get(ws);
      if (!session) return;

      if (msg.type === 'channel:create') {
        const cleanName = (msg.name || '').trim().slice(0, 32);
        if (!cleanName) return;
        const slug = cleanName
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
        const id = channels.has(slug) || !slug ? `${slug || 'canal'}-${Math.random().toString(36).slice(2, 6)}` : slug;
        const frequency = (msg.frequency || '').trim().slice(0, 12) || `${(144 + Math.random() * 4).toFixed(3)}`;
        const description = (msg.description || '').trim().slice(0, 80) || 'Canal personnalisé';

        channels.set(id, {
          id,
          name: cleanName,
          frequency,
          description,
          activeSpeakerId: null,
          activeSpeakerName: null,
          clips: [],
        });

        // Switch creator into new channel
        finalizeActiveSpeaker(session);
        const prevChannel = session.channelId;
        session.channelId = id;

        broadcastAll({ type: 'channels:update', channels: getChannelSummaries() });
        broadcastToChannel(prevChannel, {
          type: 'peers:update',
          channelId: prevChannel,
          peers: getChannelPeers(prevChannel),
        });
        broadcastToChannel(id, {
          type: 'peers:update',
          channelId: id,
          peers: getChannelPeers(id),
        });
        sendJson(ws, { type: 'clips:sync', channelId: id, clips: [] });
        return;
      }

      if (msg.type === 'channel:switch') {
        if (!channels.has(msg.channelId) || session.channelId === msg.channelId) return;
        finalizeActiveSpeaker(session);
        const prevChannel = session.channelId;
        session.channelId = msg.channelId;

        const targetCh = channels.get(msg.channelId)!;
        broadcastAll({ type: 'channels:update', channels: getChannelSummaries() });
        broadcastToChannel(prevChannel, {
          type: 'peers:update',
          channelId: prevChannel,
          peers: getChannelPeers(prevChannel),
        });
        broadcastToChannel(msg.channelId, {
          type: 'peers:update',
          channelId: msg.channelId,
          peers: getChannelPeers(msg.channelId),
        });
        sendJson(ws, { type: 'clips:sync', channelId: msg.channelId, clips: targetCh.clips });
        return;
      }

      if (msg.type === 'ptt:start') {
        const ch = channels.get(session.channelId);
        if (!ch || ch.id !== msg.channelId) return;

        if (ch.activeSpeakerId && ch.activeSpeakerId !== session.userId) {
          sendJson(ws, {
            type: 'ptt:busy',
            channelId: ch.id,
            speakerId: ch.activeSpeakerId,
            speakerName: ch.activeSpeakerName || 'Un opérateur',
          });
          return;
        }

        ch.activeSpeakerId = session.userId;
        ch.activeSpeakerName = session.displayName;
        session.activeChunks = [];
        session.txStartTime = Date.now();

        sendJson(ws, { type: 'ptt:granted', channelId: ch.id });
        broadcastToChannel(ch.id, {
          type: 'ptt:speaker',
          channelId: ch.id,
          speakerId: session.userId,
          speakerName: session.displayName,
        });
        broadcastToChannel(ch.id, {
          type: 'peers:update',
          channelId: ch.id,
          peers: getChannelPeers(ch.id),
        });
        broadcastAll({ type: 'channels:update', channels: getChannelSummaries() });
        return;
      }

      if (msg.type === 'ptt:audio') {
        const ch = channels.get(session.channelId);
        if (!ch || ch.activeSpeakerId !== session.userId) return;
        if (!msg.pcmBase64) return;

        session.activeSampleRate = msg.sampleRate || 16000;
        const buf = Buffer.from(msg.pcmBase64, 'base64');
        // Cap recording memory per transmission (~30 seconds at 16kHz 16-bit = 960KB)
        const totalSize = session.activeChunks.reduce((acc, b) => acc + b.length, 0);
        if (totalSize < 960_000) {
          session.activeChunks.push(buf);
        }

        broadcastToChannel(
          ch.id,
          {
            type: 'ptt:audio',
            channelId: ch.id,
            senderId: session.userId,
            senderName: session.displayName,
            seq: msg.seq,
            sampleRate: session.activeSampleRate,
            pcmBase64: msg.pcmBase64,
            rms: msg.rms,
          },
          ws
        );
        return;
      }

      if (msg.type === 'ptt:stop') {
        finalizeActiveSpeaker(session, msg.durationMs);
      }
    });

    ws.on('close', () => {
      const session = sessions.get(ws);
      if (!session) return;
      finalizeActiveSpeaker(session);
      const prevChannel = session.channelId;
      sessions.delete(ws);

      broadcastAll({ type: 'channels:update', channels: getChannelSummaries() });
      broadcastToChannel(prevChannel, {
        type: 'peers:update',
        channelId: prevChannel,
        peers: getChannelPeers(prevChannel),
      });
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`VoxLink PTT server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

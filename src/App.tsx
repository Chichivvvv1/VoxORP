import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import {
  Radio,
  Users,
  Sliders,
  Layers,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Plus,
  Search,
  Play,
  Square,
  ExternalLink,
  Sun,
  Moon,
  Check,
  UserCheck,
  RefreshCw,
  Headphones,
  LogIn,
  LogOut,
  Lock,
  Shield,
  MessageSquare,
} from 'lucide-react';
import {
  base64ToInt16,
  createWavBlobUrlFromChunks,
  pttAudioEngine,
} from './audio/pttAudioEngine';
import { KeybindingPanel } from './components/KeybindingPanel';
import { MultiPlatformPanel } from './components/MultiPlatformPanel';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SalonMembersPanel } from './components/SalonMembersPanel';
import { WaveformVisualizer } from './components/WaveformVisualizer';
import { auth, db, handleFirestoreError, OperationType, signInWithGooglePopup } from './firebase';
import { MqttWsClient } from './network/mqttWsClient';
import {
  createHiddenSalon,
  ensureUserAccountAndProfile,
  joinHiddenSalonByExactName,
  leaveHiddenSalon,
  updateAccountDisplayName,
} from './services/salonService';
import type {
  ChannelMember,
  ChannelSummary,
  HiddenChannelDoc,
  PeerInfo,
  PttKeybinding,
  PttTriggerMode,
  SavedChannel,
  VoiceClipMeta,
} from './types/ptt';
import {
  detectPlatform,
  formatKeybinding,
  isNewerSemver,
  matchesKeybinding,
  platformLabel,
  toElectronAccelerator,
} from './utils/platform';

type NavTab = 'radio' | 'channels' | 'keybind' | 'platforms';
type ListSubTab = 'channels' | 'contacts';

const DEFAULT_BINDING: PttKeybinding = {
  code: 'Space',
  label: 'Espace',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
};

const ECHO_CHANNEL: ChannelSummary = {
  id: 'echo',
  name: 'Echo (Test Micro)',
  frequency: 'TEST',
  description: 'Parlez et réécoutez votre voix instantanément',
  memberCount: 1,
  activeSpeakerId: null,
  activeSpeakerName: null,
};

function getStoredValue<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [displayName, setDisplayName] = useState<string>(() =>
    getStoredValue<string>('voxlink_display_name', 'Opérateur')
  );
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(displayName);

  const [darkMode, setDarkMode] = useState<boolean>(() =>
    getStoredValue<boolean>('voxlink_dark', true)
  );
  const [activeTab, setActiveTab] = useState<NavTab>('radio');
  const [listTab, setListTab] = useState<ListSubTab>('channels');
  const [miniMode, setMiniMode] = useState(false);

  const [savedChannels, setSavedChannels] = useState<SavedChannel[]>([]);
  const [channelDocsMap, setChannelDocsMap] = useState<Record<string, HiddenChannelDoc>>({});
  const [activeMembers, setActiveMembers] = useState<ChannelMember[]>([]);

  const [activeTargetId, setActiveTargetId] = useState<string>(() =>
    getStoredValue<string>('voxlink_target', 'echo')
  );
  const [peersMap, setPeersMap] = useState<Record<string, PeerInfo & { lastSeen: number }>>({});
  const [clips, setClips] = useState<VoiceClipMeta[]>([]);

  const [connected, setConnected] = useState(false);
  const [micArmed, setMicArmed] = useState(false);
  const [txState, setTxState] = useState<'idle' | 'transmitting'>('idle');
  const [txElapsedMs, setTxElapsedMs] = useState(0);
  const [activeSpeaker, setActiveSpeaker] = useState<{
    id: string;
    name: string;
    targetId: string;
    ts: number;
  } | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [updateBanner, setUpdateBanner] = useState<{
    version: string;
    state: 'downloading' | 'ready' | 'apk';
    downloadUrl?: string;
  } | null>(null);

  const [binding, setBinding] = useState<PttKeybinding>(() =>
    getStoredValue<PttKeybinding>('voxlink_ptt_binding', DEFAULT_BINDING)
  );
  const [triggerMode, setTriggerMode] = useState<PttTriggerMode>(() =>
    getStoredValue<PttTriggerMode>('voxlink_trigger_mode', 'hold')
  );
  const [rogerBeep, setRogerBeep] = useState<boolean>(() =>
    getStoredValue<boolean>('voxlink_roger_beep', true)
  );
  const [backgroundKeepalive, setBackgroundKeepalive] = useState<boolean>(() =>
    getStoredValue<boolean>('voxlink_bg_keepalive', true)
  );
  const [volume, setVolume] = useState<number>(() =>
    getStoredValue<number>('voxlink_volume', 0.95)
  );
  const [speakerMuted, setSpeakerMuted] = useState(false);

  // Salon Create / Join forms
  const [salonPanelMode, setSalonPanelMode] = useState<'none' | 'create' | 'join'>('none');
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelFreq, setNewChannelFreq] = useState('446.094');
  const [newChannelDesc, setNewChannelDesc] = useState('');
  const [joinExactName, setJoinExactName] = useState('');
  const [salonActionBusy, setSalonActionBusy] = useState(false);

  const [playingClipId, setPlayingClipId] = useState<string | null>(null);

  const userId = authUser?.uid || 'guest_local';

  const mqttRef = useRef<MqttWsClient | null>(null);
  const txStateRef = useRef(txState);
  txStateRef.current = txState;
  const activeTargetRef = useRef(activeTargetId);
  activeTargetRef.current = activeTargetId;
  const channelDocsRef = useRef(channelDocsMap);
  channelDocsRef.current = channelDocsMap;
  const txStartedAtRef = useRef<number>(0);
  const seqRef = useRef(0);
  const rogerBeepRef = useRef(rogerBeep);
  rogerBeepRef.current = rogerBeep;
  const activeSpeakerRef = useRef(activeSpeaker);
  activeSpeakerRef.current = activeSpeaker;

  const outgoingChunksRef = useRef<Array<{ base64: string; int16: Int16Array; sampleRate: number }>>([]);
  const incomingBuffersRef = useRef<Record<string, { senderName: string; chunks: Int16Array[]; sampleRate: number }>>({});
  const clipAudioRef = useRef<HTMLAudioElement | null>(null);
  const pipWindowRef = useRef<Window | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const platform = useMemo(() => detectPlatform(), []);
  const isDesktopApp = Boolean(window.voxlinkDesktop?.isElectron);
  const pipSupported = typeof window !== 'undefined' && 'documentPictureInPicture' in window;
  const reducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    []
  );

  // Sync dark mode & local preferences
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    localStorage.setItem('voxlink_dark', JSON.stringify(darkMode));
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem('voxlink_display_name', JSON.stringify(displayName));
  }, [displayName]);
  useEffect(() => {
    localStorage.setItem('voxlink_target', JSON.stringify(activeTargetId));
  }, [activeTargetId]);
  useEffect(() => {
    localStorage.setItem('voxlink_ptt_binding', JSON.stringify(binding));
  }, [binding]);
  useEffect(() => {
    localStorage.setItem('voxlink_trigger_mode', JSON.stringify(triggerMode));
  }, [triggerMode]);
  useEffect(() => {
    localStorage.setItem('voxlink_roger_beep', JSON.stringify(rogerBeep));
  }, [rogerBeep]);
  useEffect(() => {
    localStorage.setItem('voxlink_bg_keepalive', JSON.stringify(backgroundKeepalive));
  }, [backgroundKeepalive]);
  useEffect(() => {
    localStorage.setItem('voxlink_volume', JSON.stringify(volume));
    pttAudioEngine.setVolume(volume);
  }, [volume]);
  useEffect(() => {
    pttAudioEngine.setSpeakerMuted(speakerMuted);
  }, [speakerMuted]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 3600);
  }, []);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthUser(user);
      setAuthReady(true);
      if (user) {
        try {
          const resolvedName = await ensureUserAccountAndProfile(user);
          setDisplayName(resolvedName);
        } catch (err) {
          console.error('Profile sync error:', err);
        }
      } else {
        setSavedChannels([]);
        setChannelDocsMap({});
        setActiveMembers([]);
        setPeersMap({});
        setActiveTargetId('echo');
      }
    });
    return () => unsub();
  }, []);

  // Listen to the user's manually created / manually joined hidden salons
  useEffect(() => {
    if (!authUser) return;
    const path = `users/${authUser.uid}/savedChannels`;
    const unsub = onSnapshot(
      collection(db, 'users', authUser.uid, 'savedChannels'),
      (snap) => {
        const list: SavedChannel[] = [];
        snap.forEach((docSnap) => {
          list.push(docSnap.data() as SavedChannel);
        });
        setSavedChannels(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, path);
      }
    );
    return () => unsub();
  }, [authUser]);

  // Hydrate each saved hidden salon document individually (never calling list on /channels)
  useEffect(() => {
    if (!authUser || savedChannels.length === 0) {
      setChannelDocsMap({});
      return;
    }

    const unsubs = savedChannels.map((sc) =>
      onSnapshot(
        doc(db, 'channels', sc.channelId),
        (snap) => {
          if (snap.exists()) {
            const data = snap.data() as HiddenChannelDoc;
            setChannelDocsMap((prev) => ({ ...prev, [sc.channelId]: data }));
          } else {
            setChannelDocsMap((prev) => {
              const next = { ...prev };
              delete next[sc.channelId];
              return next;
            });
          }
        },
        () => {
          // Ignore individual channel read errors cleanly
        }
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [authUser, savedChannels]);

  // Listen to members of the currently selected hidden salon
  const activeChannelIdForMembers =
    !activeTargetId.startsWith('dm:') && activeTargetId !== 'echo' ? activeTargetId : null;

  useEffect(() => {
    if (!authUser || !activeChannelIdForMembers) {
      setActiveMembers([]);
      return;
    }

    const unsub = onSnapshot(
      collection(db, 'channels', activeChannelIdForMembers, 'members'),
      (snap) => {
        const list: ChannelMember[] = [];
        snap.forEach((d) => {
          list.push(d.data() as ChannelMember);
        });
        setActiveMembers(list);
      },
      (err) => {
        if (err.code === 'permission-denied') {
          // Removed from salon by creator/admin
          void leaveHiddenSalon(authUser.uid, activeChannelIdForMembers);
          setActiveTargetId('echo');
          showNotice('Vous n’avez plus accès à ce salon.');
          return;
        }
        handleFirestoreError(
          err,
          OperationType.LIST,
          `channels/${activeChannelIdForMembers}/members`
        );
      }
    );

    return () => unsub();
  }, [activeChannelIdForMembers, authUser, showNotice]);

  // Sync Electron global shortcut
  useEffect(() => {
    if (!window.voxlinkDesktop?.isElectron) return;
    const accel = toElectronAccelerator(binding);
    if (accel) {
      void window.voxlinkDesktop.registerGlobalPtt(accel);
    }
  }, [binding]);

  // Automatic update checks
  useEffect(() => {
    if (window.voxlinkDesktop?.onUpdateStatus) {
      return window.voxlinkDesktop.onUpdateStatus((status) => {
        setUpdateBanner({ version: status.version, state: status.state });
      });
    }

    if (platform !== 'android') return;
    const currentVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';
    let cancelled = false;

    const checkLatestRelease = async () => {
      try {
        const res = await fetch('https://api.github.com/repos/Chichivvvv1/VoxORP/releases/latest');
        if (!res.ok) return;
        const data = (await res.json()) as {
          tag_name?: string;
          assets?: Array<{ name?: string; browser_download_url?: string }>;
        };
        const tag = data.tag_name || '';
        if (!tag || !isNewerSemver(tag, currentVersion)) return;
        const apk = data.assets?.find((a) => a.name?.endsWith('.apk'));
        if (!cancelled && apk?.browser_download_url) {
          setUpdateBanner({
            version: tag.replace(/^v/i, ''),
            state: 'apk',
            downloadUrl: apk.browser_download_url,
          });
        }
      } catch {
        // ignore offline
      }
    };

    void checkLatestRelease();
    const timer = window.setInterval(checkLatestRelease, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [platform]);

  const getChannelTopicBase = useCallback((channelId: string): string | null => {
    const ch = channelDocsRef.current[channelId];
    if (!ch?.topicKey) return null;
    return `voxlink/v1/ch/${ch.id}/${ch.topicKey}`;
  }, []);

  const publishPresence = useCallback(
    (speaking: boolean) => {
      const client = mqttRef.current;
      if (!client || !authUser) return;
      for (const ch of Object.values(channelDocsRef.current)) {
        if (!ch.topicKey) continue;
        client.publish(
          `voxlink/v1/ch/${ch.id}/${ch.topicKey}/presence`,
          JSON.stringify({
            userId,
            displayName,
            channelId: ch.id,
            activeTarget: activeTargetRef.current,
            platform,
            isSpeaking: speaking && activeTargetRef.current === ch.id,
            ts: Date.now(),
          })
        );
      }
    },
    [authUser, displayName, platform, userId]
  );

  const addClipToHistory = useCallback((clip: VoiceClipMeta) => {
    setClips((prev) => {
      if (prev.some((c) => c.id === clip.id)) return prev;
      return [clip, ...prev].slice(0, 30);
    });
  }, []);

  // Arm mic once for zero-latency Zello PTT
  const ensureMicArmed = useCallback(async () => {
    if (pttAudioEngine.isMicReady()) {
      setMicArmed(true);
      return true;
    }
    try {
      await pttAudioEngine.armMicrophone((pcmBase64, int16, sampleRate, rms) => {
        if (txStateRef.current !== 'transmitting') return;
        setAudioLevel(rms);
        outgoingChunksRef.current.push({ base64: pcmBase64, int16, sampleRate });

        const target = activeTargetRef.current;
        if (target === 'echo') return;

        const client = mqttRef.current;
        if (!client) return;

        let audioTopic: string | null = null;
        if (target.startsWith('dm:')) {
          audioTopic = `voxlink/v1/dm/${target.slice(3)}/audio`;
        } else {
          const base = getChannelTopicBase(target);
          if (base) audioTopic = `${base}/audio`;
        }
        if (!audioTopic) return;

        seqRef.current += 1;
        client.publish(
          audioTopic,
          JSON.stringify({
            senderId: userId,
            senderName: displayName,
            targetId: target,
            seq: seqRef.current,
            sampleRate,
            pcmBase64,
            rms,
          })
        );
      });
      setMicArmed(true);
      return true;
    } catch {
      setMicArmed(false);
      showNotice('Autorisez le microphone pour parler sur VoxLink.');
      return false;
    }
  }, [displayName, getChannelTopicBase, showNotice, userId]);

  const channelKeysSignature = useMemo(
    () =>
      Object.values(channelDocsMap)
        .map((c) => `${c.id}:${c.topicKey}`)
        .sort()
        .join('|'),
    [channelDocsMap]
  );

  // Connect real-time MQTT-over-WSS client ONLY to the user's private saved salons & direct inbox
  useEffect(() => {
    if (!authUser) {
      setConnected(false);
      return;
    }

    const client = new MqttWsClient(`${userId}_${Math.random().toString(36).slice(2, 6)}`);
    mqttRef.current = client;

    client.subscribe(`voxlink/v1/dm/${userId}/floor`);
    client.subscribe(`voxlink/v1/dm/${userId}/audio`);

    for (const ch of Object.values(channelDocsRef.current)) {
      if (!ch.topicKey) continue;
      const base = `voxlink/v1/ch/${ch.id}/${ch.topicKey}`;
      client.subscribe(`${base}/presence`);
      client.subscribe(`${base}/floor`);
      client.subscribe(`${base}/audio`);
    }

    client.onConnect = () => {
      setConnected(true);
      publishPresence(false);
    };

    client.onDisconnect = () => {
      setConnected(false);
    };

    client.onMessage = (topic, rawPayload) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(rawPayload) as Record<string, unknown>;
      } catch {
        return;
      }

      if (topic.endsWith('/presence')) {
        const peerId = String(data.userId || '');
        if (!peerId) return;
        const chId = String(data.channelId || '');
        setPeersMap((prev) => ({
          ...prev,
          [peerId]: {
            userId: peerId,
            displayName: String(data.displayName || 'Opérateur'),
            channelId: String(data.activeTarget || chId),
            platform: (data.platform as PeerInfo['platform']) || 'web',
            isSpeaking: Boolean(data.isSpeaking),
            joinedAt: prev[peerId]?.joinedAt || Date.now(),
            lastSeen: Date.now(),
          },
        }));
        return;
      }

      if (topic.endsWith('/floor')) {
        const senderId = String(data.userId || '');
        if (!senderId || senderId === userId) return;
        const senderName = String(data.displayName || 'Opérateur');
        const targetId = topic.includes('/dm/') ? `dm:${senderId}` : String(data.targetId || '');
        const action = String(data.type || '');

        if (action === 'start') {
          incomingBuffersRef.current[senderId] = {
            senderName,
            chunks: [],
            sampleRate: 16000,
          };
          setActiveSpeaker({ id: senderId, name: senderName, targetId, ts: Date.now() });
          if (rogerBeepRef.current) pttAudioEngine.playTone('rx_start');
        } else if (action === 'stop') {
          if (activeSpeakerRef.current?.id === senderId) {
            setActiveSpeaker(null);
            setAudioLevel(0);
          }
          if (rogerBeepRef.current) pttAudioEngine.playTone('roger');
          const rec = incomingBuffersRef.current[senderId];
          delete incomingBuffersRef.current[senderId];
          if (rec && rec.chunks.length > 0) {
            const url = createWavBlobUrlFromChunks(rec.chunks, rec.sampleRate);
            if (url) {
              addClipToHistory({
                id: `rx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                channelId: targetId,
                senderId,
                senderName: rec.senderName,
                durationMs: Number(data.durationMs || 1000),
                createdAt: Date.now(),
                audioUrl: url,
              });
            }
          }
        }
        return;
      }

      if (topic.endsWith('/audio')) {
        const senderId = String(data.senderId || '');
        if (!senderId || senderId === userId) return;
        const senderName = String(data.displayName || data.senderName || 'Opérateur');
        const targetId = topic.includes('/dm/') ? `dm:${senderId}` : String(data.targetId || '');

        const shouldPlay =
          topic.includes('/dm/') || activeTargetRef.current === targetId;

        if (!shouldPlay) return;

        const pcmBase64 = String(data.pcmBase64 || '');
        const sampleRate = Number(data.sampleRate || 16000);
        const rms = Number(data.rms || 0.2);

        if (!activeSpeakerRef.current) {
          setActiveSpeaker({ id: senderId, name: senderName, targetId, ts: Date.now() });
        }
        setAudioLevel(rms);
        pttAudioEngine.enqueueIncomingPcm(pcmBase64, sampleRate);

        if (!incomingBuffersRef.current[senderId]) {
          incomingBuffersRef.current[senderId] = { senderName, chunks: [], sampleRate };
        }
        incomingBuffersRef.current[senderId].chunks.push(base64ToInt16(pcmBase64));
      }
    };

    client.connect();

    const heartbeat = window.setInterval(() => {
      publishPresence(txStateRef.current === 'transmitting');
      const now = Date.now();
      setPeersMap((prev) => {
        const next: typeof prev = {};
        for (const [k, v] of Object.entries(prev)) {
          if (now - v.lastSeen < 18000 || k === userId) {
            next[k] = v;
          }
        }
        return next;
      });
      if (activeSpeakerRef.current && now - activeSpeakerRef.current.ts > 18000) {
        setActiveSpeaker(null);
      }
    }, 5500);

    return () => {
      window.clearInterval(heartbeat);
      client.disconnect();
    };
  }, [addClipToHistory, authUser, channelKeysSignature, publishPresence, userId]);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  }, []);

  const stopPtt = useCallback(async () => {
    if (txStateRef.current === 'idle') return;
    txStateRef.current = 'idle';
    setTxState('idle');
    pttAudioEngine.setTransmitting(false);
    setAudioLevel(0);
    releaseWakeLock();

    if ('vibrate' in navigator) {
      try {
        navigator.vibrate(15);
      } catch {
        // ignore
      }
    }

    const durationMs = txStartedAtRef.current ? Date.now() - txStartedAtRef.current : 0;
    txStartedAtRef.current = 0;
    setTxElapsedMs(0);

    if (rogerBeepRef.current) {
      pttAudioEngine.playTone('roger');
    }

    const target = activeTargetRef.current;
    const chunks = outgoingChunksRef.current;
    outgoingChunksRef.current = [];

    const int16List = chunks.map((c) => c.int16);
    const wavUrl = createWavBlobUrlFromChunks(int16List, 16000);
    if (wavUrl) {
      addClipToHistory({
        id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        channelId: target,
        senderId: userId,
        senderName: `${displayName} (vous)`,
        durationMs: Math.max(300, durationMs),
        createdAt: Date.now(),
        audioUrl: wavUrl,
      });
    }

    if (target === 'echo') {
      if (chunks.length > 0) {
        setTimeout(() => {
          pttAudioEngine.playTone('rx_start');
          setActiveSpeaker({ id: 'echo_bot', name: 'Echo (Test Micro)', targetId: 'echo', ts: Date.now() });
          for (const c of chunks) {
            pttAudioEngine.enqueueIncomingPcm(c.base64, c.sampleRate);
          }
          setTimeout(() => {
            setActiveSpeaker((cur) => (cur?.id === 'echo_bot' ? null : cur));
            if (rogerBeepRef.current) pttAudioEngine.playTone('roger');
          }, Math.max(450, durationMs + 120));
        }, 350);
      }
      return;
    }

    const client = mqttRef.current;
    if (client) {
      let floorTopic: string | null = null;
      if (target.startsWith('dm:')) {
        floorTopic = `voxlink/v1/dm/${target.slice(3)}/floor`;
      } else {
        const base = getChannelTopicBase(target);
        if (base) floorTopic = `${base}/floor`;
      }
      if (floorTopic) {
        client.publish(
          floorTopic,
          JSON.stringify({
            type: 'stop',
            userId,
            displayName,
            targetId: target,
            durationMs,
          })
        );
        publishPresence(false);
      }
    }
  }, [addClipToHistory, displayName, getChannelTopicBase, publishPresence, releaseWakeLock, userId]);

  const startPtt = useCallback(async () => {
    if (txStateRef.current !== 'idle') return;

    const target = activeTargetRef.current;
    if (target !== 'echo' && !authUser) {
      showNotice('Connectez-vous pour parler dans un salon privé.');
      return;
    }

    const spk = activeSpeakerRef.current;
    if (spk && spk.id !== userId && spk.targetId === target && Date.now() - spk.ts < 12000) {
      pttAudioEngine.playTone('busy');
      showNotice(`${spk.name} est déjà en train de parler.`);
      return;
    }

    pttAudioEngine.ensureContext();
    if (backgroundKeepalive) {
      pttAudioEngine.setBackgroundKeepalive(true);
    }

    const armed = await ensureMicArmed();
    if (!armed) return;

    if ('wakeLock' in navigator) {
      try {
        const sentinel = await (
          navigator as unknown as {
            wakeLock: { request: (t: string) => Promise<{ release: () => Promise<void> }> };
          }
        ).wakeLock.request('screen');
        wakeLockRef.current = sentinel;
      } catch {
        // ignore
      }
    }

    if ('vibrate' in navigator) {
      try {
        navigator.vibrate(25);
      } catch {
        // ignore
      }
    }

    outgoingChunksRef.current = [];
    seqRef.current = 0;
    txStartedAtRef.current = Date.now();
    txStateRef.current = 'transmitting';
    setTxState('transmitting');
    pttAudioEngine.setTransmitting(true);

    if (rogerBeepRef.current) {
      pttAudioEngine.playTone('tx_start');
    }

    if (target !== 'echo') {
      const client = mqttRef.current;
      if (client) {
        let floorTopic: string | null = null;
        if (target.startsWith('dm:')) {
          floorTopic = `voxlink/v1/dm/${target.slice(3)}/floor`;
        } else {
          const base = getChannelTopicBase(target);
          if (base) floorTopic = `${base}/floor`;
        }
        if (floorTopic) {
          client.publish(
            floorTopic,
            JSON.stringify({
              type: 'start',
              userId,
              displayName,
              targetId: target,
            })
          );
          publishPresence(true);
        }
      }
    }
  }, [authUser, backgroundKeepalive, displayName, ensureMicArmed, getChannelTopicBase, publishPresence, showNotice, userId]);

  const togglePtt = useCallback(() => {
    if (txStateRef.current === 'idle') {
      void startPtt();
    } else {
      void stopPtt();
    }
  }, [startPtt, stopPtt]);

  useEffect(() => {
    if (txState !== 'transmitting') return;
    const id = window.setInterval(() => {
      if (txStartedAtRef.current) {
        setTxElapsedMs(Date.now() - txStartedAtRef.current);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [txState]);

  // Custom keybinding & mouse side-button listener
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (!matchesKeybinding(e, binding)) return;
      e.preventDefault();
      if (e.repeat) return;

      if (triggerMode === 'hold') void startPtt();
      else togglePtt();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (triggerMode !== 'hold') return;
      if (e.code === binding.code) void stopPtt();
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (binding.mouseButton === undefined || e.button !== binding.mouseButton) return;
      e.preventDefault();
      if (triggerMode === 'hold') void startPtt();
      else togglePtt();
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (triggerMode !== 'hold') return;
      if (binding.mouseButton !== undefined && e.button === binding.mouseButton) {
        e.preventDefault();
        void stopPtt();
      }
    };

    const handleBlur = () => {
      if (triggerMode === 'hold' && !isDesktopApp && txStateRef.current !== 'idle') {
        void stopPtt();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleBlur);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [binding, isDesktopApp, startPtt, stopPtt, togglePtt, triggerMode]);

  useEffect(() => {
    if (!window.voxlinkDesktop?.onGlobalPttPressed) return;
    return window.voxlinkDesktop.onGlobalPttPressed(() => {
      togglePtt();
    });
  }, [togglePtt]);

  // Channels list = Echo + ONLY the user's manually created or manually joined hidden salons!
  const channels = useMemo<ChannelSummary[]>(() => {
    const peers = Object.values(peersMap);
    const personalSalons: ChannelSummary[] = savedChannels.map((sc) => {
      const hydrated = channelDocsMap[sc.channelId];
      return {
        id: sc.channelId,
        name: hydrated?.name || sc.name,
        frequency: hydrated?.frequency || sc.frequency,
        description: hydrated?.description || sc.description,
        topicKey: hydrated?.topicKey,
        creatorId: hydrated?.creatorId,
        creatorName: hydrated?.creatorName,
        memberCount: peers.filter((p) => p.channelId === sc.channelId).length,
        activeSpeakerId:
          activeSpeaker && activeSpeaker.targetId === sc.channelId ? activeSpeaker.id : null,
        activeSpeakerName:
          activeSpeaker && activeSpeaker.targetId === sc.channelId ? activeSpeaker.name : null,
      };
    });

    return [ECHO_CHANNEL, ...personalSalons];
  }, [activeSpeaker, channelDocsMap, peersMap, savedChannels]);

  const onlineContacts = useMemo(
    () => Object.values(peersMap).sort((a, b) => (a.userId === userId ? -1 : b.lastSeen - a.lastSeen)),
    [peersMap, userId]
  );

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeTargetId) || (activeTargetId.startsWith('dm:') ? null : ECHO_CHANNEL),
    [activeTargetId, channels]
  );

  const activeHiddenDoc = useMemo(
    () => (!activeTargetId.startsWith('dm:') && activeTargetId !== 'echo' ? channelDocsMap[activeTargetId] || null : null),
    [activeTargetId, channelDocsMap]
  );

  const activeContact = useMemo(() => {
    if (!activeTargetId.startsWith('dm:')) return null;
    const pid = activeTargetId.slice(3);
    return peersMap[pid] || { userId: pid, displayName: 'Contact', channelId: '', platform: 'web' as const, isSpeaking: false, joinedAt: 0 };
  }, [activeTargetId, peersMap]);

  const activeTitle = activeContact
    ? `Privé : ${activeContact.displayName}`
    : activeChannel?.name || 'Echo (Test Micro)';

  // MediaSession metadata for Samsung Bluetooth / lock screen
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: activeTitle,
      artist:
        txState === 'transmitting'
          ? 'Transmission micro active'
          : activeSpeaker
          ? `Réception : ${activeSpeaker.name}`
          : 'En écoute',
      album: 'VoxLink Radio',
    });

    if (backgroundKeepalive) {
      navigator.mediaSession.setActionHandler('play', () => togglePtt());
      navigator.mediaSession.setActionHandler('pause', () => togglePtt());
      navigator.mediaSession.setActionHandler('nexttrack', () => togglePtt());
    }
  }, [activeSpeaker, activeTitle, backgroundKeepalive, togglePtt, txState]);

  const updatePipContent = useCallback(() => {
    const pipWin = pipWindowRef.current;
    if (!pipWin || pipWin.closed) return;
    const statusEl = pipWin.document.getElementById('vox-pip-status');
    const btnEl = pipWin.document.getElementById('vox-pip-ptt');
    const chanEl = pipWin.document.getElementById('vox-pip-channel');
    if (chanEl) chanEl.textContent = activeTitle;
    if (statusEl) {
      statusEl.textContent =
        txState === 'transmitting'
          ? `Émission (${formatDuration(txElapsedMs)})`
          : activeSpeaker && activeSpeaker.id !== userId
          ? `Réception : ${activeSpeaker.name}`
          : 'Canal libre — en écoute';
    }
    if (btnEl) {
      const isTx = txState === 'transmitting';
      btnEl.textContent = isTx ? 'MICRO ACTIF — RELÂCHER' : 'PARLER (PTT)';
      btnEl.style.background = isTx ? '#FF4D2D' : '#1E2330';
    }
  }, [activeSpeaker, activeTitle, txElapsedMs, txState, userId]);

  useEffect(() => {
    updatePipContent();
  }, [updatePipContent]);

  const openFloatingPip = async () => {
    if (isDesktopApp && window.voxlinkDesktop?.setMiniMode) {
      const next = !miniMode;
      setMiniMode(next);
      await window.voxlinkDesktop.setMiniMode(next);
      return;
    }

    if (!window.documentPictureInPicture) {
      showNotice('Fenêtre flottante disponible sur Chrome/Edge Desktop et ChromeOS.');
      return;
    }
    try {
      if (pipWindowRef.current && !pipWindowRef.current.closed) {
        pipWindowRef.current.focus();
        return;
      }
      const pipWin = await window.documentPictureInPicture.requestWindow({
        width: 320,
        height: 220,
      });
      pipWindowRef.current = pipWin;
      pipWin.document.body.innerHTML = `
        <div style="margin:0;padding:16px;font-family:system-ui,sans-serif;background:#0C0E12;color:#F8FAFC;height:100vh;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;">
          <div>
            <div style="font-size:13px;color:#94A3B8;font-weight:600;" id="vox-pip-channel">${activeTitle}</div>
            <div style="margin-top:6px;font-size:14px;font-weight:600;" id="vox-pip-status">En écoute</div>
          </div>
          <button id="vox-pip-ptt" style="width:100%;height:80px;border-radius:14px;border:1px solid rgba(255,255,255,0.14);background:#1E2330;color:#fff;font-weight:700;font-size:14px;cursor:pointer;">
            PARLER (PTT)
          </button>
        </div>
      `;
      const btn = pipWin.document.getElementById('vox-pip-ptt');
      if (btn) {
        btn.addEventListener('pointerdown', () => {
          if (triggerMode === 'hold') void startPtt();
          else togglePtt();
        });
        btn.addEventListener('pointerup', () => {
          if (triggerMode === 'hold') void stopPtt();
        });
      }
      pipWin.addEventListener('pagehide', () => {
        pipWindowRef.current = null;
      });
      updatePipContent();
    } catch {
      showNotice('Impossible d’ouvrir la fenêtre flottante.');
    }
  };

  const isLocalHostOrFile =
    typeof window !== 'undefined' &&
    (window.location.protocol === 'file:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');

  const handleSignIn = async () => {
    setAuthBusy(true);
    try {
      await signInWithGooglePopup();
      showNotice('Compte connecté avec succès.');
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        showNotice(
          isLocalHostOrFile
            ? 'Si la fenêtre Google affichait « The requested action is invalid », ajoutez « localhost » dans Firebase Console → Authentication → Paramètres → Domaines autorisés.'
            : 'Connexion annulée.'
        );
      } else if (code === 'auth/popup-blocked') {
        showNotice('La fenêtre de connexion Google a été bloquée par le navigateur.');
      } else if (
        code === 'auth/operation-not-supported-in-this-environment' ||
        code === 'auth/unauthorized-domain'
      ) {
        showNotice(
          'Domaine non autorisé pour Google Auth : ajoutez « localhost » dans Firebase Console ou utilisez la version PWA Web.'
        );
      } else {
        showNotice('Impossible de connecter le compte Google pour le moment.');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (txStateRef.current !== 'idle') void stopPtt();
    await signOut(auth);
    showNotice('Déconnecté.');
  };

  const handleSelectTarget = (targetId: string) => {
    if (targetId === activeTargetId) {
      setActiveTab('radio');
      return;
    }
    if (txStateRef.current !== 'idle') void stopPtt();
    setActiveTargetId(targetId);
    setActiveTab('radio');
    publishPresence(false);
  };

  const handleCreateHiddenSalon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser) {
      showNotice('Connectez-vous pour créer un salon privé.');
      return;
    }
    setSalonActionBusy(true);
    try {
      const res = await createHiddenSalon({
        user: authUser,
        displayName,
        name: newChannelName,
        frequency: newChannelFreq,
        description: newChannelDesc,
      });
      if (!res.ok) {
        showNotice(res.reason);
        return;
      }
      setChannelDocsMap((prev) => ({ ...prev, [res.channel.id]: res.channel }));
      setNewChannelName('');
      setNewChannelDesc('');
      setSalonPanelMode('none');
      handleSelectTarget(res.channel.id);
      showNotice(`Salon « ${res.channel.name} » créé. Vous en êtes le créateur.`);
    } finally {
      setSalonActionBusy(false);
    }
  };

  const handleJoinHiddenSalon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser) {
      showNotice('Connectez-vous pour ajouter un salon.');
      return;
    }
    setSalonActionBusy(true);
    try {
      const res = await joinHiddenSalonByExactName({
        user: authUser,
        displayName,
        rawName: joinExactName,
      });
      if (!res.ok) {
        showNotice(res.reason);
        return;
      }
      setChannelDocsMap((prev) => ({ ...prev, [res.channel.id]: res.channel }));
      setJoinExactName('');
      setSalonPanelMode('none');
      handleSelectTarget(res.channel.id);
      showNotice(`Salon « ${res.channel.name} » ajouté à votre liste.`);
    } finally {
      setSalonActionBusy(false);
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftName.trim().slice(0, 32);
    if (!clean) return;
    setDisplayName(clean);
    setEditingName(false);
    if (authUser) {
      await updateAccountDisplayName(
        authUser.uid,
        clean,
        savedChannels.map((c) => c.channelId)
      );
    }
    setTimeout(() => publishPresence(false), 50);
  };

  const togglePlayClip = (clip: VoiceClipMeta) => {
    if (playingClipId === clip.id && clipAudioRef.current) {
      clipAudioRef.current.pause();
      clipAudioRef.current = null;
      setPlayingClipId(null);
      return;
    }

    if (clipAudioRef.current) clipAudioRef.current.pause();
    const audio = new Audio(clip.audioUrl);
    audio.volume = speakerMuted ? 0 : volume;
    clipAudioRef.current = audio;
    setPlayingClipId(clip.id);
    audio.onended = () => {
      setPlayingClipId(null);
      clipAudioRef.current = null;
    };
    audio.onerror = () => {
      setPlayingClipId(null);
    };
    void audio.play();
  };

  const isReceiving = Boolean(activeSpeaker && activeSpeaker.id !== userId);
  const waveformMode: 'idle' | 'tx' | 'rx' =
    txState === 'transmitting' ? 'tx' : isReceiving ? 'rx' : 'idle';

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'radio', label: 'Radio', icon: Radio },
    { id: 'channels', label: 'Salons', icon: Users },
    { id: 'keybind', label: 'Touche PTT', icon: Sliders },
    { id: 'platforms', label: 'Multi-OS', icon: Layers },
  ];

  const mySalonRole = useMemo(() => {
    if (!authUser || !activeHiddenDoc) return null;
    if (activeHiddenDoc.creatorId === authUser.uid) return 'Créateur';
    const me = activeMembers.find((m) => m.uid === authUser.uid);
    if (me?.role === 'admin') return 'Admin';
    return 'Membre';
  }, [activeHiddenDoc, activeMembers, authUser]);

  const renderChannelsAndContacts = () => (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-[#151820] border border-slate-200 dark:border-white/10">
        <button
          type="button"
          onClick={() => setListTab('channels')}
          className={`rounded-lg py-2 px-3 text-xs font-semibold transition-colors min-h-[38px] ${
            listTab === 'channels'
              ? 'bg-white dark:bg-[#1E2330] text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          Mes salons ({channels.length})
        </button>
        <button
          type="button"
          onClick={() => setListTab('contacts')}
          className={`rounded-lg py-2 px-3 text-xs font-semibold transition-colors min-h-[38px] ${
            listTab === 'contacts'
              ? 'bg-white dark:bg-[#1E2330] text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          En ligne ({onlineContacts.length})
        </button>
      </div>

      {listTab === 'channels' ? (
        <>
          {!authUser && authReady && (
            <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <Lock className="h-4 w-4 text-[#FF4D2D] shrink-0 mt-0.5" />
                <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Les salons sont privés et invisibles. Connectez votre compte pour créer un salon ou ajouter un salon existant par son nom exact.
                </div>
              </div>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void handleSignIn()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#FF4D2D] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#e54325] min-h-[42px]"
              >
                <LogIn className="h-4 w-4" />
                <span>{authBusy ? 'Connexion…' : 'Se connecter avec Google'}</span>
              </button>
              {isLocalHostOrFile && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Astuce app installée : vérifiez que <code className="font-mono">localhost</code> est ajouté dans Firebase Console → Authentication → Paramètres → Domaines autorisés.
                </p>
              )}
            </div>
          )}

          {authUser && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  setSalonPanelMode((m) => (m === 'join' ? 'none' : 'join'))
                }
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors min-h-[40px] ${
                  salonPanelMode === 'join'
                    ? 'border-[#FF4D2D] bg-[#FF4D2D]/10 text-[#FF4D2D]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
                <span>Ajouter par nom</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setSalonPanelMode((m) => (m === 'create' ? 'none' : 'create'))
                }
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors min-h-[40px] ${
                  salonPanelMode === 'create'
                    ? 'border-[#FF4D2D] bg-[#FF4D2D]/10 text-[#FF4D2D]'
                    : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5'
                }`}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Créer un salon</span>
              </button>
            </div>
          )}

          {salonPanelMode === 'join' && authUser && (
            <form
              onSubmit={(e) => void handleJoinHiddenSalon(e)}
              className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#0C0E12] p-3.5 space-y-2.5"
            >
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Rejoindre un salon masqué
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Aucun annuaire public : saisissez le nom exact communiqué par son créateur.
              </p>
              <input
                type="text"
                value={joinExactName}
                onChange={(e) => setJoinExactName(e.target.value)}
                placeholder="Nom exact du salon"
                maxLength={40}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSalonPanelMode('none')}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={salonActionBusy}
                  className="rounded-lg bg-[#FF4D2D] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#e54325]"
                >
                  {salonActionBusy ? 'Recherche…' : 'Ajouter'}
                </button>
              </div>
            </form>
          )}

          {salonPanelMode === 'create' && authUser && (
            <form
              onSubmit={(e) => void handleCreateHiddenSalon(e)}
              className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#0C0E12] p-3.5 space-y-2.5"
            >
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Nouveau salon privé
              </div>
              <input
                type="text"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value)}
                placeholder="Nom exact du salon (ex: Escouade-Nord)"
                maxLength={40}
                required
                className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={newChannelFreq}
                  onChange={(e) => setNewChannelFreq(e.target.value)}
                  placeholder="Fréquence"
                  maxLength={16}
                  className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 font-mono text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
                />
                <input
                  type="text"
                  value={newChannelDesc}
                  onChange={(e) => setNewChannelDesc(e.target.value)}
                  placeholder="Note courte"
                  maxLength={80}
                  className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSalonPanelMode('none')}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={salonActionBusy}
                  className="rounded-lg bg-[#FF4D2D] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#e54325]"
                >
                  {salonActionBusy ? 'Création…' : 'Créer le salon'}
                </button>
              </div>
            </form>
          )}

          <div className="divide-y divide-slate-200 dark:divide-white/8 rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] overflow-hidden">
            {channels.map((ch) => {
              const selected = ch.id === activeTargetId;
              const isEcho = ch.id === 'echo';
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => handleSelectTarget(ch.id)}
                  className={`w-full text-left px-4 py-3.5 transition-colors flex items-center justify-between gap-3 min-h-[56px] ${
                    selected
                      ? 'bg-[#FF4D2D]/10 dark:bg-[#FF4D2D]/12'
                      : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {isEcho ? (
                        <Headphones className="h-3.5 w-3.5 text-[#FF4D2D] shrink-0" />
                      ) : (
                        <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      )}
                      <span
                        className={`text-sm font-semibold truncate ${
                          selected ? 'text-[#FF4D2D]' : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {ch.name}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono">{ch.frequency}</span>
                      <span aria-hidden="true">·</span>
                      <span>{isEcho ? 'Test local' : `${ch.memberCount} en ligne`}</span>
                    </div>
                  </div>
                  {ch.activeSpeakerName && (
                    <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                      Parle
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] divide-y divide-slate-100 dark:divide-white/8 overflow-hidden">
          {onlineContacts.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Aucun membre en ligne dans vos salons privés.
            </div>
          ) : (
            onlineContacts.map((peer) => {
              const isSelf = peer.userId === userId;
              const dmId = `dm:${peer.userId}`;
              const selected = activeTargetId === dmId;
              return (
                <button
                  key={peer.userId}
                  type="button"
                  disabled={isSelf}
                  onClick={() => !isSelf && handleSelectTarget(dmId)}
                  className={`w-full text-left px-4 py-3 flex items-center justify-between gap-2 min-h-[56px] ${
                    selected
                      ? 'bg-[#FF4D2D]/10'
                      : isSelf
                      ? 'opacity-75 cursor-default'
                      : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                      {peer.displayName} {isSelf ? '(vous)' : ''}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {platformLabel(peer.platform)}
                    </div>
                  </div>
                  {peer.isSpeaking ? (
                    <span className="text-xs font-semibold text-[#FF4D2D] shrink-0">Parle</span>
                  ) : !isSelf ? (
                    <MessageSquare className="h-4 w-4 text-slate-400 shrink-0" />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );

  const renderClipHistory = () => (
    <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
          Messages vocaux
        </h3>
        <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
          {clips.length} récents
        </span>
      </div>

      {clips.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          Testez votre micro sur « Echo (Test Micro) » ou parlez dans un salon pour réécouter les messages.
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-white/8 max-h-[340px] overflow-y-auto">
          {clips.map((clip) => {
            const isPlaying = playingClipId === clip.id;
            return (
              <div key={clip.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {clip.senderName}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono">
                    <span>{formatDuration(clip.durationMs)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatTime(clip.createdAt)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => togglePlayClip(clip)}
                  aria-label={isPlaying ? 'Arrêter la lecture' : 'Réécouter le message'}
                  className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                    isPlaying
                      ? 'border-[#FF4D2D] bg-[#FF4D2D] text-white'
                      : 'border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5'
                  }`}
                >
                  {isPlaying ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F5F7] dark:bg-[#0C0E12] text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-30 h-14 border-b border-slate-200 dark:border-white/10 bg-white/90 dark:bg-[#0C0E12]/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-8 px-4 sm:px-6">
          <a
            href="#radio"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('radio');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            VoxLink
          </a>

          {!miniMode && (
            <nav className="hidden lg:flex items-center gap-6">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 py-1 border-b-2 ${
                      active
                        ? 'border-[#FF4D2D] text-slate-900 dark:text-white'
                        : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          )}

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            {(pipSupported || isDesktopApp) && (
              <button
                type="button"
                onClick={() => void openFloatingPip()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-white/15 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {isDesktopApp ? (miniMode ? 'Agrandir' : 'Mini-mode') : 'Mode flottant'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 py-5 pb-24 lg:pb-8">
        {/* Account & Radio Toolbar */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            <span
              className={
                !authUser
                  ? 'text-slate-500 dark:text-slate-400 font-medium'
                  : connected
                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                  : 'text-amber-500 font-semibold'
              }
            >
              {!authUser
                ? 'Mode local (non connecté)'
                : connected
                ? 'Réseau privé actif'
                : 'Connexion réseau…'}
            </span>
            <span aria-hidden="true">·</span>
            {authUser ? (
              <>
                {editingName ? (
                  <form onSubmit={(e) => void handleSaveName(e)} className="inline-flex items-center gap-1.5">
                    <input
                      type="text"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      maxLength={32}
                      autoFocus
                      className="rounded border border-slate-300 dark:border-white/20 bg-white dark:bg-[#151820] px-2 py-1 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
                    />
                    <button
                      type="submit"
                      className="inline-flex h-7 w-7 items-center justify-center rounded bg-[#FF4D2D] text-white"
                      aria-label="Enregistrer l’indicatif"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftName(displayName);
                      setEditingName(true);
                    }}
                    className="inline-flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200 hover:text-[#FF4D2D] transition-colors"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    <span>{displayName}</span>
                  </button>
                )}
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-[#FF4D2D] transition-colors"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Déconnexion</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void handleSignIn()}
                className="inline-flex items-center gap-1.5 font-semibold text-[#FF4D2D] hover:underline"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>{authBusy ? 'Connexion…' : 'Connexion Google'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!micArmed && (
              <button
                type="button"
                onClick={() => void ensureMicArmed()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#FF4D2D]/40 bg-[#FF4D2D]/10 px-3 py-1.5 text-xs font-semibold text-[#FF4D2D] hover:bg-[#FF4D2D]/20 min-h-[38px]"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>Armer le micro</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSpeakerMuted((m) => !m)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 min-h-[38px]"
            >
              {speakerMuted ? <VolumeX className="h-3.5 w-3.5 text-amber-500" /> : <Volume2 className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{speakerMuted ? 'Muet' : 'Haut-parleur'}</span>
            </button>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 min-h-[38px]"
              aria-label="Changer de thème"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{darkMode ? 'Clair' : 'Sombre'}</span>
            </button>
          </div>
        </div>

        {updateBanner && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FF4D2D]/30 bg-[#FF4D2D]/10 px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-white">
              <RefreshCw className={`h-3.5 w-3.5 text-[#FF4D2D] ${updateBanner.state === 'downloading' ? 'animate-spin' : ''}`} />
              <span>
                {updateBanner.state === 'downloading'
                  ? `Téléchargement automatique de la version ${updateBanner.version}…`
                  : updateBanner.state === 'ready'
                  ? `Mise à jour ${updateBanner.version} téléchargée et prête.`
                  : `Nouvelle version ${updateBanner.version} disponible pour Android.`}
              </span>
            </div>
            {updateBanner.state === 'ready' && (
              <button
                type="button"
                onClick={() => void window.voxlinkDesktop?.installUpdate?.()}
                className="rounded-lg bg-[#FF4D2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e54325]"
              >
                Redémarrer et appliquer
              </button>
            )}
            {updateBanner.state === 'apk' && updateBanner.downloadUrl && (
              <a
                href={updateBanner.downloadUrl}
                className="rounded-lg bg-[#FF4D2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e54325]"
              >
                Installer la mise à jour
              </a>
            )}
          </div>
        )}

        {notice && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-700 dark:text-amber-300"
          >
            {notice}
          </div>
        )}

        {activeTab === 'radio' && (
          <div className={`grid grid-cols-1 ${miniMode ? '' : 'lg:grid-cols-[290px_1fr_330px]'} gap-6 items-start`}>
            {!miniMode && <aside className="hidden lg:block">{renderChannelsAndContacts()}</aside>}

            <section className="rounded-3xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-6 sm:p-8 flex flex-col justify-between min-h-[460px]">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
                      {activeTitle}
                    </h1>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    {activeContact ? (
                      <span>Appel direct 1-à-1 · {platformLabel(activeContact.platform)}</span>
                    ) : (
                      <>
                        <span className="font-mono font-medium text-slate-700 dark:text-slate-300">
                          {activeChannel?.frequency || 'TEST'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {activeTargetId === 'echo'
                            ? 'Test local instantané'
                            : `${activeChannel?.memberCount || 0} en ligne`}
                        </span>
                        {mySalonRole && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-semibold text-[#FF4D2D]">
                              <Shield className="h-3 w-3" />
                              {mySalonRole}
                            </span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('keybind')}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/5 min-h-[38px]"
                >
                  <span>Touche :</span>
                  <span className="font-mono font-semibold text-[#FF4D2D]">
                    {formatKeybinding(binding)}
                  </span>
                </button>
              </div>

              <div className="my-6 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#0C0E12] p-4">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span
                    className={`font-semibold ${
                      txState === 'transmitting'
                        ? 'text-[#FF4D2D]'
                        : isReceiving
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {txState === 'transmitting'
                      ? 'Émission en direct'
                      : isReceiving
                      ? `Réception : ${activeSpeaker?.name}`
                      : micArmed
                      ? 'Micro prêt — en écoute'
                      : 'En veille — appuyez pour parler'}
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {txState === 'transmitting' ? formatDuration(txElapsedMs) : '16 kHz'}
                  </span>
                </div>
                <WaveformVisualizer
                  mode={waveformMode}
                  level={audioLevel}
                  reducedMotion={reducedMotion}
                />
              </div>

              <div className="flex flex-col items-center justify-center py-2">
                <button
                  type="button"
                  aria-pressed={txState === 'transmitting'}
                  onPointerDown={(e) => {
                    if (triggerMode === 'hold') {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      void startPtt();
                    }
                  }}
                  onPointerUp={() => {
                    if (triggerMode === 'hold') void stopPtt();
                  }}
                  onPointerCancel={() => {
                    if (triggerMode === 'hold') void stopPtt();
                  }}
                  onClick={() => {
                    if (triggerMode === 'toggle') togglePtt();
                  }}
                  className={`relative select-none touch-none flex h-44 w-44 sm:h-48 sm:w-48 flex-col items-center justify-center rounded-full border-4 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF4D2D] ${
                    txState === 'transmitting'
                      ? 'scale-[0.97] border-[#FF4D2D] bg-[#FF4D2D] text-white shadow-xl shadow-[#FF4D2D]/30'
                      : isReceiving
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-slate-300 dark:border-white/15 bg-slate-100 dark:bg-[#1E2330] text-slate-900 dark:text-white hover:border-[#FF4D2D]/60 active:scale-[0.97]'
                  }`}
                >
                  {txState === 'transmitting' ? (
                    <Mic className="h-12 w-12" />
                  ) : isReceiving ? (
                    <Volume2 className="h-12 w-12" />
                  ) : (
                    <MicOff className="h-12 w-12 opacity-80" />
                  )}
                  <span className="mt-3 text-sm font-bold tracking-tight">
                    {txState === 'transmitting'
                      ? triggerMode === 'hold'
                        ? 'Relâcher pour finir'
                        : 'Appuyer pour couper'
                      : triggerMode === 'hold'
                      ? 'Maintenir pour parler'
                      : 'Appuyer pour parler'}
                  </span>
                </button>

                <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  {triggerMode === 'hold'
                    ? `Maintenez ${formatKeybinding(binding)} ou le bouton central pour émettre.`
                    : `Appuyez sur ${formatKeybinding(binding)} pour parler en main libre.`}
                </p>
              </div>
            </section>

            {!miniMode && (
              <aside className="space-y-5">
                {activeHiddenDoc && authUser && (
                  <SalonMembersPanel
                    channel={activeHiddenDoc}
                    currentUid={authUser.uid}
                    members={activeMembers}
                    onlinePeers={peersMap}
                    onStartDirectCall={(uid) => handleSelectTarget(`dm:${uid}`)}
                    onLeftOrDeleted={() => handleSelectTarget('echo')}
                    onNotice={showNotice}
                  />
                )}
                {renderClipHistory()}
              </aside>
            )}
          </div>
        )}

        {activeTab === 'channels' && (
          <div className="mx-auto max-w-2xl space-y-6">
            {renderChannelsAndContacts()}
            {activeHiddenDoc && authUser && (
              <SalonMembersPanel
                channel={activeHiddenDoc}
                currentUid={authUser.uid}
                members={activeMembers}
                onlinePeers={peersMap}
                onStartDirectCall={(uid) => handleSelectTarget(`dm:${uid}`)}
                onLeftOrDeleted={() => handleSelectTarget('echo')}
                onNotice={showNotice}
              />
            )}
          </div>
        )}

        {activeTab === 'keybind' && (
          <div className="mx-auto max-w-2xl">
            <KeybindingPanel
              binding={binding}
              triggerMode={triggerMode}
              rogerBeep={rogerBeep}
              backgroundKeepalive={backgroundKeepalive}
              volume={volume}
              isDesktopApp={isDesktopApp}
              onChangeBinding={setBinding}
              onChangeTriggerMode={(mode) => {
                if (txStateRef.current !== 'idle') void stopPtt();
                setTriggerMode(mode);
              }}
              onChangeRogerBeep={setRogerBeep}
              onChangeBackgroundKeepalive={(enabled) => {
                setBackgroundKeepalive(enabled);
                pttAudioEngine.setBackgroundKeepalive(enabled);
              }}
              onChangeVolume={setVolume}
            />
          </div>
        )}

        {activeTab === 'platforms' && (
          <div className="mx-auto max-w-5xl">
            <MultiPlatformPanel
              pipSupported={pipSupported}
              onOpenPip={() => void openFloatingPip()}
            />
          </div>
        )}
      </main>

      <nav
        aria-label="Navigation principale"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 dark:border-white/10 bg-white/95 dark:bg-[#0C0E12]/95 backdrop-blur-md pb-safe"
      >
        <div className="grid grid-cols-4 h-14 items-center">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex flex-col items-center justify-center min-h-[44px] text-[11px] font-medium transition-colors ${
                  active ? 'text-[#FF4D2D]' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="mt-0.5 truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <OfflineIndicator />
    </div>
  );
}

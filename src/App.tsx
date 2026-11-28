import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Play,
  Square,
  ExternalLink,
  Sun,
  Moon,
  Check,
  UserCheck,
  RefreshCw,
} from 'lucide-react';
import { pttAudioEngine } from './audio/pttAudioEngine';
import { KeybindingPanel } from './components/KeybindingPanel';
import { MultiPlatformPanel } from './components/MultiPlatformPanel';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { WaveformVisualizer } from './components/WaveformVisualizer';
import type {
  ChannelSummary,
  ClientToServerMessage,
  PeerInfo,
  PttKeybinding,
  PttTriggerMode,
  ServerToClientMessage,
  VoiceClipMeta,
} from './types/ptt';
import {
  detectPlatform,
  formatKeybinding,
  isNewerSemver,
  matchesKeybinding,
  platformLabel,
  resolveServerOrigin,
  resolveWsUrl,
  toElectronAccelerator,
} from './utils/platform';

type NavTab = 'radio' | 'channels' | 'keybind' | 'platforms';

const DEFAULT_BINDING: PttKeybinding = {
  code: 'Space',
  label: 'Espace',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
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
  const [userId] = useState<string>(() => {
    const existing = getStoredValue<string>('voxlink_user_id', '');
    if (existing) return existing;
    const generated = `op_${Math.random().toString(36).slice(2, 9)}`;
    localStorage.setItem('voxlink_user_id', JSON.stringify(generated));
    return generated;
  });

  const [displayName, setDisplayName] = useState<string>(() =>
    getStoredValue<string>('voxlink_display_name', `Opérateur-${userId.slice(-3).toUpperCase()}`)
  );
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(displayName);

  const [darkMode, setDarkMode] = useState<boolean>(() =>
    getStoredValue<boolean>('voxlink_dark', true)
  );
  const [activeTab, setActiveTab] = useState<NavTab>('radio');

  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string>(() =>
    getStoredValue<string>('voxlink_channel', 'general')
  );
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [clips, setClips] = useState<VoiceClipMeta[]>([]);

  const [wsConnected, setWsConnected] = useState(false);
  const [txState, setTxState] = useState<'idle' | 'requesting' | 'transmitting'>('idle');
  const [txElapsedMs, setTxElapsedMs] = useState(0);
  const [activeSpeaker, setActiveSpeaker] = useState<{ id: string; name: string } | null>(null);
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
    getStoredValue<number>('voxlink_volume', 0.9)
  );
  const [speakerMuted, setSpeakerMuted] = useState(false);

  const [showCreateChannel, setShowCreateChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelFreq, setNewChannelFreq] = useState('446.094');
  const [newChannelDesc, setNewChannelDesc] = useState('');

  const [playingClipId, setPlayingClipId] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const txStateRef = useRef(txState);
  txStateRef.current = txState;
  const activeChannelRef = useRef(activeChannelId);
  activeChannelRef.current = activeChannelId;
  const txStartedAtRef = useRef<number>(0);
  const seqRef = useRef(0);
  const rogerBeepRef = useRef(rogerBeep);
  rogerBeepRef.current = rogerBeep;
  const clipAudioRef = useRef<HTMLAudioElement | null>(null);
  const pipWindowRef = useRef<Window | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const lastRxSpeakerRef = useRef<string | null>(null);

  const platform = useMemo(() => detectPlatform(), []);
  const isDesktopApp = Boolean(window.voxlinkDesktop?.isElectron);
  const pipSupported = typeof window !== 'undefined' && 'documentPictureInPicture' in window;
  const reducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    []
  );

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('voxlink_dark', JSON.stringify(darkMode));
  }, [darkMode]);

  // Persist user settings
  useEffect(() => {
    localStorage.setItem('voxlink_display_name', JSON.stringify(displayName));
  }, [displayName]);
  useEffect(() => {
    localStorage.setItem('voxlink_channel', JSON.stringify(activeChannelId));
  }, [activeChannelId]);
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
    }, 3200);
  }, []);

  const sendWs = useCallback((msg: ClientToServerMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  // Sync Electron OS-level global shortcut whenever binding changes
  useEffect(() => {
    if (!window.voxlinkDesktop?.isElectron) return;
    const accel = toElectronAccelerator(binding);
    if (accel) {
      void window.voxlinkDesktop.registerGlobalPtt(accel);
    }
  }, [binding]);

  // Automatic update listener (Electron silent updater + GitHub Releases check for Android APK)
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
        // ignore offline check failure
      }
    };

    void checkLatestRelease();
    const timer = window.setInterval(checkLatestRelease, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [platform]);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      void wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  }, []);

  const stopPtt = useCallback(async () => {
    const current = txStateRef.current;
    if (current === 'idle') return;

    txStateRef.current = 'idle';
    setTxState('idle');
    setAudioLevel(0);
    await pttAudioEngine.stopCapture();
    releaseWakeLock();

    const durationMs = txStartedAtRef.current ? Date.now() - txStartedAtRef.current : 0;
    txStartedAtRef.current = 0;
    setTxElapsedMs(0);

    sendWs({
      type: 'ptt:stop',
      channelId: activeChannelRef.current,
      durationMs,
    });

    if (rogerBeepRef.current && current === 'transmitting') {
      pttAudioEngine.playTone('roger');
    }
  }, [releaseWakeLock, sendWs]);

  const beginMicStream = useCallback(async () => {
    try {
      pttAudioEngine.ensureContext();
      if (backgroundKeepalive) {
        pttAudioEngine.setBackgroundKeepalive(true);
      }

      if ('wakeLock' in navigator) {
        try {
          const sentinel = await (
            navigator as unknown as { wakeLock: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }
          ).wakeLock.request('screen');
          wakeLockRef.current = sentinel;
        } catch {
          // ignore unsupported wake lock
        }
      }

      seqRef.current = 0;
      txStartedAtRef.current = Date.now();
      await pttAudioEngine.startCapture((pcmBase64, sampleRate, rms) => {
        if (txStateRef.current !== 'transmitting') return;
        setAudioLevel(rms);
        seqRef.current += 1;
        sendWs({
          type: 'ptt:audio',
          channelId: activeChannelRef.current,
          seq: seqRef.current,
          sampleRate,
          pcmBase64,
          rms,
        });
      });
    } catch {
      showNotice('Accès au microphone refusé ou indisponible.');
      await stopPtt();
    }
  }, [backgroundKeepalive, sendWs, showNotice, stopPtt]);

  const startPtt = useCallback(() => {
    if (txStateRef.current !== 'idle') return;
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      showNotice('Connexion radio en cours…');
      return;
    }
    pttAudioEngine.ensureContext();
    if (backgroundKeepalive) {
      pttAudioEngine.setBackgroundKeepalive(true);
    }
    txStateRef.current = 'requesting';
    setTxState('requesting');
    sendWs({
      type: 'ptt:start',
      channelId: activeChannelRef.current,
    });
  }, [backgroundKeepalive, sendWs, showNotice]);

  const togglePtt = useCallback(() => {
    if (txStateRef.current === 'idle') {
      startPtt();
    } else {
      void stopPtt();
    }
  }, [startPtt, stopPtt]);

  // Transmission timer
  useEffect(() => {
    if (txState !== 'transmitting') return;
    const id = window.setInterval(() => {
      if (txStartedAtRef.current) {
        setTxElapsedMs(Date.now() - txStartedAtRef.current);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [txState]);

  // WebSocket lifecycle with automatic reconnection
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(resolveWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'auth:join',
            userId,
            displayName,
            channelId: activeChannelRef.current,
            platform,
          } satisfies ClientToServerMessage)
        );
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onmessage = (event) => {
        let msg: ServerToClientMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerToClientMessage;
        } catch {
          return;
        }

        if (msg.type === 'state:init') {
          setChannels(msg.channels);
          setActiveChannelId(msg.activeChannelId);
          setPeers(msg.peers);
          setClips(msg.clips);
          const ch = msg.channels.find((c) => c.id === msg.activeChannelId);
          setActiveSpeaker(
            ch?.activeSpeakerId ? { id: ch.activeSpeakerId, name: ch.activeSpeakerName || 'Opérateur' } : null
          );
        } else if (msg.type === 'channels:update') {
          setChannels(msg.channels);
        } else if (msg.type === 'peers:update') {
          if (msg.channelId === activeChannelRef.current) {
            setPeers(msg.peers);
          }
        } else if (msg.type === 'ptt:granted') {
          if (txStateRef.current === 'requesting') {
            txStateRef.current = 'transmitting';
            setTxState('transmitting');
            if (rogerBeepRef.current) {
              pttAudioEngine.playTone('tx_start');
            }
            void beginMicStream();
          }
        } else if (msg.type === 'ptt:busy') {
          txStateRef.current = 'idle';
          setTxState('idle');
          pttAudioEngine.playTone('busy');
          showNotice(`${msg.speakerName} est déjà en train de parler.`);
        } else if (msg.type === 'ptt:speaker') {
          if (msg.channelId !== activeChannelRef.current) return;
          if (msg.speakerId) {
            setActiveSpeaker({ id: msg.speakerId, name: msg.speakerName || 'Opérateur' });
            if (msg.speakerId !== userId && lastRxSpeakerRef.current !== msg.speakerId) {
              lastRxSpeakerRef.current = msg.speakerId;
              if (rogerBeepRef.current) pttAudioEngine.playTone('rx_start');
            }
          } else {
            setActiveSpeaker(null);
            setAudioLevel(0);
            if (lastRxSpeakerRef.current && lastRxSpeakerRef.current !== userId && rogerBeepRef.current) {
              pttAudioEngine.playTone('roger');
            }
            lastRxSpeakerRef.current = null;
          }
        } else if (msg.type === 'ptt:audio') {
          if (msg.channelId !== activeChannelRef.current || msg.senderId === userId) return;
          setAudioLevel(msg.rms);
          pttAudioEngine.enqueueIncomingPcm(msg.pcmBase64, msg.sampleRate);
        } else if (msg.type === 'clip:added') {
          if (msg.clip.channelId !== activeChannelRef.current) return;
          setClips((prev) => {
            if (prev.some((c) => c.id === msg.clip.id)) return prev;
            return [msg.clip, ...prev].slice(0, 25);
          });
        } else if (msg.type === 'clips:sync') {
          if (msg.channelId === activeChannelRef.current) {
            setClips(msg.clips);
          }
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (txStateRef.current !== 'idle') {
          void stopPtt();
        }
        if (!closed) {
          const delay = Math.min(8000, 700 * Math.pow(1.5, attempt));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      wsRef.current?.close();
    };
  }, [beginMicStream, displayName, platform, showNotice, stopPtt, userId]);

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

      if (triggerMode === 'hold') {
        startPtt();
      } else {
        togglePtt();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (triggerMode !== 'hold') return;
      if (e.code === binding.code) {
        void stopPtt();
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (binding.mouseButton === undefined || e.button !== binding.mouseButton) return;
      e.preventDefault();
      if (triggerMode === 'hold') {
        startPtt();
      } else {
        togglePtt();
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (triggerMode !== 'hold') return;
      if (binding.mouseButton !== undefined && e.button === binding.mouseButton) {
        e.preventDefault();
        void stopPtt();
      }
    };

    const handleBlur = () => {
      // Release hold-mode PTT if window loses focus (unless using Electron global shortcut)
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

  // Electron OS-wide globalShortcut callback
  useEffect(() => {
    if (!window.voxlinkDesktop?.onGlobalPttPressed) return;
    return window.voxlinkDesktop.onGlobalPttPressed(() => {
      togglePtt();
    });
  }, [togglePtt]);

  // MediaSession integration for Samsung Bluetooth headset / lock screen controls
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const channelObj = channels.find((c) => c.id === activeChannelId);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: channelObj ? `${channelObj.name} (${channelObj.frequency} MHz)` : 'VoxLink PTT',
      artist: txState === 'transmitting' ? 'Transmission micro active' : activeSpeaker ? `Réception : ${activeSpeaker.name}` : 'En écoute',
      album: 'VoxLink Radio',
    });

    if (backgroundKeepalive) {
      navigator.mediaSession.setActionHandler('play', () => togglePtt());
      navigator.mediaSession.setActionHandler('pause', () => togglePtt());
      navigator.mediaSession.setActionHandler('nexttrack', () => togglePtt());
    }
  }, [activeChannelId, activeSpeaker, backgroundKeepalive, channels, togglePtt, txState]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === activeChannelId) || channels[0],
    [activeChannelId, channels]
  );

  // Sync Floating Picture-in-Picture mini-radio UI when open
  const updatePipContent = useCallback(() => {
    const pipWin = pipWindowRef.current;
    if (!pipWin || pipWin.closed) return;
    const statusEl = pipWin.document.getElementById('vox-pip-status');
    const btnEl = pipWin.document.getElementById('vox-pip-ptt');
    const chanEl = pipWin.document.getElementById('vox-pip-channel');
    if (chanEl && activeChannel) {
      chanEl.textContent = `${activeChannel.name} · ${activeChannel.frequency} MHz`;
    }
    if (statusEl) {
      statusEl.textContent =
        txState === 'transmitting'
          ? `Émission en cours (${formatDuration(txElapsedMs)})`
          : activeSpeaker && activeSpeaker.id !== userId
          ? `Réception : ${activeSpeaker.name}`
          : 'Canal libre — en écoute';
    }
    if (btnEl) {
      const isTx = txState === 'transmitting' || txState === 'requesting';
      btnEl.textContent = isTx ? 'MICRO ACTIF — RELÂCHER' : 'PARLER (PTT)';
      btnEl.style.background = isTx ? '#FF4D2D' : '#1E2330';
    }
  }, [activeChannel, activeSpeaker, txElapsedMs, txState, userId]);

  useEffect(() => {
    updatePipContent();
  }, [updatePipContent]);

  const openFloatingPip = async () => {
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
            <div style="font-size:12px;color:#94A3B8;font-weight:600;" id="vox-pip-channel">${activeChannel?.name || 'VoxLink PTT'}</div>
            <div style="margin-top:6px;font-size:14px;font-weight:600;" id="vox-pip-status">En écoute</div>
          </div>
          <button id="vox-pip-ptt" style="width:100%;height:76px;border-radius:14px;border:1px solid rgba(255,255,255,0.14);background:#1E2330;color:#fff;font-weight:700;font-size:14px;cursor:pointer;">
            PARLER (PTT)
          </button>
        </div>
      `;
      const btn = pipWin.document.getElementById('vox-pip-ptt');
      if (btn) {
        btn.addEventListener('pointerdown', () => {
          if (triggerMode === 'hold') startPtt();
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

  const handleSwitchChannel = (channelId: string) => {
    if (channelId === activeChannelId) return;
    if (txStateRef.current !== 'idle') {
      void stopPtt();
    }
    setActiveChannelId(channelId);
    setActiveSpeaker(null);
    sendWs({ type: 'channel:switch', channelId });
    setActiveTab('radio');
  };

  const handleCreateChannel = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newChannelName.trim();
    if (!clean) return;
    sendWs({
      type: 'channel:create',
      name: clean,
      frequency: newChannelFreq.trim() || '446.094',
      description: newChannelDesc.trim() || 'Canal personnalisé',
    });
    setNewChannelName('');
    setNewChannelDesc('');
    setShowCreateChannel(false);
    setActiveTab('radio');
  };

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftName.trim();
    if (!clean) return;
    setDisplayName(clean);
    setEditingName(false);
    sendWs({
      type: 'auth:join',
      userId,
      displayName: clean,
      channelId: activeChannelId,
      platform,
    });
  };

  const togglePlayClip = (clip: VoiceClipMeta) => {
    if (playingClipId === clip.id && clipAudioRef.current) {
      clipAudioRef.current.pause();
      clipAudioRef.current = null;
      setPlayingClipId(null);
      return;
    }

    if (clipAudioRef.current) {
      clipAudioRef.current.pause();
    }
    const audioSrc = clip.audioUrl.startsWith('http')
      ? clip.audioUrl
      : `${resolveServerOrigin()}${clip.audioUrl}`;
    const audio = new Audio(audioSrc);
    audio.volume = speakerMuted ? 0 : volume;
    clipAudioRef.current = audio;
    setPlayingClipId(clip.id);
    audio.onended = () => {
      setPlayingClipId(null);
      clipAudioRef.current = null;
    };
    audio.onerror = () => {
      setPlayingClipId(null);
      showNotice('Ce message vocal a expiré du serveur.');
    };
    void audio.play();
  };

  const isReceiving = Boolean(activeSpeaker && activeSpeaker.id !== userId);
  const waveformMode: 'idle' | 'tx' | 'rx' =
    txState === 'transmitting' ? 'tx' : isReceiving ? 'rx' : 'idle';

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'radio', label: 'Radio', icon: Radio },
    { id: 'channels', label: 'Canaux', icon: Users },
    { id: 'keybind', label: 'Touche PTT', icon: Sliders },
    { id: 'platforms', label: 'Multi-OS', icon: Layers },
  ];

  const renderChannelList = () => (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
          Canaux actifs
        </h2>
        <button
          type="button"
          onClick={() => setShowCreateChannel((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 min-h-[36px]"
        >
          <Plus className="h-3.5 w-3.5" />
          Nouveau
        </button>
      </div>

      {showCreateChannel && (
        <form
          onSubmit={handleCreateChannel}
          className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#0C0E12] p-3.5 space-y-2.5"
        >
          <input
            type="text"
            value={newChannelName}
            onChange={(e) => setNewChannelName(e.target.value)}
            placeholder="Nom du canal (ex: Chantier Nord)"
            maxLength={32}
            required
            className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={newChannelFreq}
              onChange={(e) => setNewChannelFreq(e.target.value)}
              placeholder="Fréquence MHz"
              maxLength={12}
              className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 font-mono text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
            />
            <input
              type="text"
              value={newChannelDesc}
              onChange={(e) => setNewChannelDesc(e.target.value)}
              placeholder="Description"
              maxLength={60}
              className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateChannel(false)}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-white"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#FF4D2D] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#e54325]"
            >
              Créer
            </button>
          </div>
        </form>
      )}

      <div className="divide-y divide-slate-200 dark:divide-white/8 rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] overflow-hidden">
        {channels.map((ch) => {
          const selected = ch.id === activeChannelId;
          return (
            <button
              key={ch.id}
              type="button"
              onClick={() => handleSwitchChannel(ch.id)}
              className={`w-full text-left px-4 py-3.5 transition-colors flex items-center justify-between gap-3 min-h-[56px] ${
                selected
                  ? 'bg-[#FF4D2D]/10 dark:bg-[#FF4D2D]/12'
                  : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-sm font-semibold truncate ${
                      selected ? 'text-[#FF4D2D]' : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {ch.name}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono">{ch.frequency} MHz</span>
                  <span aria-hidden="true">·</span>
                  <span>{ch.memberCount} en ligne</span>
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

      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Opérateurs sur ce canal ({peers.length})
          </h3>
        </div>
        <div className="mt-3 divide-y divide-slate-100 dark:divide-white/8">
          {peers.length === 0 ? (
            <div className="py-3 text-xs text-slate-500 dark:text-slate-400">
              Aucun autre opérateur connecté pour le moment.
            </div>
          ) : (
            peers.map((peer) => (
              <div key={peer.userId} className="flex items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {peer.displayName} {peer.userId === userId ? '(vous)' : ''}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {platformLabel(peer.platform)}
                  </div>
                </div>
                {peer.isSpeaking && (
                  <span className="text-xs font-semibold text-[#FF4D2D] shrink-0">
                    Émission
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );

  const renderClipHistory = () => (
    <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
          Historique des voix
        </h3>
        <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
          {clips.length} messages
        </span>
      </div>

      {clips.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
          Aucune transmission enregistrée sur ce canal. Maintenez le bouton PTT pour parler.
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-white/8 max-h-[420px] overflow-y-auto">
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
      {/* Top Bar Contract: Zone 1 (Wordmark) — Zone 2 (Single-line links) — Zone 3 (1 primary action) */}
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

          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
            {pipSupported && (
              <button
                type="button"
                onClick={() => void openFloatingPip()}
                className="hidden sm:inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-white/15 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Mode flottant
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 py-5 pb-24 lg:pb-8">
        {/* Workspace Toolbar (below Top Bar) */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            <span className={wsConnected ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-amber-500 font-semibold'}>
              {wsConnected ? 'Réseau connecté' : 'Reconnexion…'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{platformLabel(platform)}</span>
            <span aria-hidden="true">·</span>
            {editingName ? (
              <form onSubmit={handleSaveName} className="inline-flex items-center gap-1.5">
                <input
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  maxLength={28}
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
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSpeakerMuted((m) => !m)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 min-h-[38px]"
            >
              {speakerMuted ? <VolumeX className="h-3.5 w-3.5 text-amber-500" /> : <Volume2 className="h-3.5 w-3.5" />}
              <span>{speakerMuted ? 'Muet' : 'Haut-parleur'}</span>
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

        {/* Radio Transceiver View (3-column on desktop, thumb-first on mobile) */}
        {activeTab === 'radio' && (
          <div className="grid grid-cols-1 lg:grid-cols-[270px_1fr_320px] gap-6 items-start">
            {/* Desktop Left Column: Channels & Peers */}
            <aside className="hidden lg:block">{renderChannelList()}</aside>

            {/* Center Focal Anchor: Active PTT Transceiver */}
            <section className="rounded-3xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-6 sm:p-8 flex flex-col justify-between min-h-[480px]">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
                    {activeChannel ? activeChannel.name : 'Canal Général'}
                  </h1>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-medium text-slate-700 dark:text-slate-300">
                      {activeChannel?.frequency || '146.520'} MHz
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{peers.length} connecté{peers.length > 1 ? 's' : ''}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate max-w-[260px]">
                      {activeChannel?.description || 'Fréquence ouverte'}
                    </span>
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

              {/* Acoustic Waveform & Live TX/RX Indicator */}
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
                      : txState === 'requesting'
                      ? 'Ouverture du canal…'
                      : isReceiving
                      ? `Réception : ${activeSpeaker?.name}`
                      : 'En veille — canal libre'}
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {txState === 'transmitting' ? formatDuration(txElapsedMs) : '16 kHz PCM'}
                  </span>
                </div>
                <WaveformVisualizer
                  mode={waveformMode}
                  level={audioLevel}
                  reducedMotion={reducedMotion}
                />
              </div>

              {/* Giant Tactile PTT Button in Natural Thumb Zone */}
              <div className="flex flex-col items-center justify-center py-2">
                <button
                  type="button"
                  aria-pressed={txState !== 'idle'}
                  onPointerDown={(e) => {
                    if (triggerMode === 'hold') {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      startPtt();
                    }
                  }}
                  onPointerUp={() => {
                    if (triggerMode === 'hold') {
                      void stopPtt();
                    }
                  }}
                  onPointerCancel={() => {
                    if (triggerMode === 'hold') {
                      void stopPtt();
                    }
                  }}
                  onClick={() => {
                    if (triggerMode === 'toggle') {
                      togglePtt();
                    }
                  }}
                  className={`relative select-none touch-none flex h-44 w-44 sm:h-48 sm:w-48 flex-col items-center justify-center rounded-full border-4 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF4D2D] ${
                    txState === 'transmitting'
                      ? 'scale-[0.97] border-[#FF4D2D] bg-[#FF4D2D] text-white shadow-xl shadow-[#FF4D2D]/30'
                      : txState === 'requesting'
                      ? 'border-amber-500 bg-amber-500/20 text-amber-500'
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
                    : `Appuyez une fois sur ${formatKeybinding(binding)} pour parler en main libre.`}
                </p>
              </div>
            </section>

            {/* Desktop Right Column: Clips + Quick Background Controls */}
            <aside className="space-y-5">
              {renderClipHistory()}
            </aside>
          </div>
        )}

        {activeTab === 'channels' && (
          <div className="mx-auto max-w-2xl">{renderChannelList()}</div>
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

      {/* Mobile Fixed Bottom Thumb-Zone Nav Bar (strictly <= 15% mobile viewport together with 56px top bar) */}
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
                  active
                    ? 'text-[#FF4D2D]'
                    : 'text-slate-500 dark:text-slate-400'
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

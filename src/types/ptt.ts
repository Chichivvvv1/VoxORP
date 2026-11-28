export type PlatformKind = 'android' | 'chromeos' | 'windows' | 'linux' | 'macos' | 'web';

export type PttTriggerMode = 'hold' | 'toggle';

export interface PttKeybinding {
  code: string;
  label: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  mouseButton?: number; // e.g., 3 or 4 for side mouse buttons
}

export interface ChannelSummary {
  id: string;
  name: string;
  frequency: string;
  description: string;
  memberCount: number;
  activeSpeakerId: string | null;
  activeSpeakerName: string | null;
}

export interface PeerInfo {
  userId: string;
  displayName: string;
  channelId: string;
  platform: PlatformKind;
  isSpeaking: boolean;
  joinedAt: number;
}

export interface VoiceClipMeta {
  id: string;
  channelId: string;
  senderId: string;
  senderName: string;
  durationMs: number;
  createdAt: number;
  audioUrl: string;
}

export type ClientToServerMessage =
  | {
      type: 'auth:join';
      userId: string;
      displayName: string;
      channelId: string;
      platform: PlatformKind;
    }
  | {
      type: 'channel:switch';
      channelId: string;
    }
  | {
      type: 'channel:create';
      name: string;
      frequency: string;
      description: string;
    }
  | {
      type: 'ptt:start';
      channelId: string;
    }
  | {
      type: 'ptt:audio';
      channelId: string;
      seq: number;
      sampleRate: number;
      pcmBase64: string;
      rms: number;
    }
  | {
      type: 'ptt:stop';
      channelId: string;
      durationMs: number;
    }
  | {
      type: 'ping';
    };

export type ServerToClientMessage =
  | {
      type: 'state:init';
      userId: string;
      channels: ChannelSummary[];
      activeChannelId: string;
      peers: PeerInfo[];
      clips: VoiceClipMeta[];
    }
  | {
      type: 'channels:update';
      channels: ChannelSummary[];
    }
  | {
      type: 'peers:update';
      channelId: string;
      peers: PeerInfo[];
    }
  | {
      type: 'ptt:granted';
      channelId: string;
    }
  | {
      type: 'ptt:busy';
      channelId: string;
      speakerId: string;
      speakerName: string;
    }
  | {
      type: 'ptt:speaker';
      channelId: string;
      speakerId: string | null;
      speakerName: string | null;
    }
  | {
      type: 'ptt:audio';
      channelId: string;
      senderId: string;
      senderName: string;
      seq: number;
      sampleRate: number;
      pcmBase64: string;
      rms: number;
    }
  | {
      type: 'clip:added';
      clip: VoiceClipMeta;
    }
  | {
      type: 'clips:sync';
      channelId: string;
      clips: VoiceClipMeta[];
    }
  | {
      type: 'pong';
      serverTime: number;
    };

import React, { useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  LogOut,
  MessageSquare,
  Shield,
  ShieldOff,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import {
  deleteHiddenSalon,
  leaveHiddenSalon,
  removeSalonMember,
  setSalonMemberRole,
  updateSalonMetadata,
} from '../services/salonService';
import type { ChannelMember, HiddenChannelDoc, PeerInfo } from '../types/ptt';

interface SalonMembersPanelProps {
  channel: HiddenChannelDoc;
  currentUid: string;
  members: ChannelMember[];
  onlinePeers: Record<string, PeerInfo & { lastSeen: number }>;
  onStartDirectCall: (memberUid: string) => void;
  onLeftOrDeleted: (channelId: string) => void;
  onNotice: (msg: string) => void;
}

export const SalonMembersPanel: React.FC<SalonMembersPanelProps> = ({
  channel,
  currentUid,
  members,
  onlinePeers,
  onStartDirectCall,
  onLeftOrDeleted,
  onNotice,
}) => {
  const [copiedName, setCopiedName] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);
  const [draftFreq, setDraftFreq] = useState(channel.frequency);
  const [draftDesc, setDraftDesc] = useState(channel.description || '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isCreator = channel.creatorId === currentUid;
  const myMember = members.find((m) => m.uid === currentUid);
  const isAdmin = isCreator || myMember?.role === 'admin';

  const sortedMembers = [...members].sort((a, b) => {
    const rank = { creator: 0, admin: 1, member: 2 };
    if (rank[a.role] !== rank[b.role]) return rank[a.role] - rank[b.role];
    return a.displayName.localeCompare(b.displayName, 'fr');
  });

  const handleCopyExactName = async () => {
    try {
      await navigator.clipboard.writeText(channel.name);
      setCopiedName(true);
      setTimeout(() => setCopiedName(false), 2000);
    } catch {
      onNotice(`Nom exact du salon : ${channel.name}`);
    }
  };

  const handleToggleAdmin = async (member: ChannelMember) => {
    if (!isCreator || member.uid === currentUid) return;
    setBusyUid(member.uid);
    try {
      const nextRole = member.role === 'admin' ? 'member' : 'admin';
      await setSalonMemberRole({
        channelId: channel.id,
        memberUid: member.uid,
        role: nextRole,
      });
      onNotice(
        nextRole === 'admin'
          ? `${member.displayName} est maintenant admin du salon.`
          : `${member.displayName} n’est plus admin.`
      );
    } finally {
      setBusyUid(null);
    }
  };

  const handleRemoveMember = async (member: ChannelMember) => {
    setBusyUid(member.uid);
    try {
      await removeSalonMember(channel.id, member.uid);
      onNotice(`${member.displayName} a été retiré du salon.`);
    } finally {
      setBusyUid(null);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateSalonMetadata({
      channelId: channel.id,
      frequency: draftFreq,
      description: draftDesc,
    });
    setEditingMeta(false);
    onNotice('Paramètres du salon mis à jour.');
  };

  const handleLeave = async () => {
    await leaveHiddenSalon(currentUid, channel.id);
    onLeftOrDeleted(channel.id);
    onNotice(`Vous avez quitté « ${channel.name} ».`);
  };

  const handleDeleteSalon = async () => {
    if (!isCreator) return;
    await deleteHiddenSalon(currentUid, channel.id);
    onLeftOrDeleted(channel.id);
    onNotice(`Le salon « ${channel.name} » a été supprimé.`);
  };

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#FF4D2D] shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              Membres & Admins
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Salon masqué · accessible uniquement via son nom exact
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleCopyExactName()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 min-h-[34px]"
        >
          {copiedName ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copiedName ? 'Nom copié' : 'Copier le nom'}</span>
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#0C0E12] px-3 py-2.5 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Nom exact à partager
          </div>
          <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate">
            {channel.name}
          </div>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setDraftFreq(channel.frequency);
              setDraftDesc(channel.description || '');
              setEditingMeta((v) => !v);
            }}
            className="text-xs font-medium text-[#FF4D2D] hover:underline shrink-0"
          >
            {editingMeta ? 'Fermer' : 'Modifier'}
          </button>
        )}
      </div>

      {editingMeta && isAdmin && (
        <form
          onSubmit={(e) => void handleSaveMeta(e)}
          className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#0C0E12] p-3 space-y-2.5"
        >
          <input
            type="text"
            value={draftFreq}
            onChange={(e) => setDraftFreq(e.target.value)}
            maxLength={16}
            placeholder="Fréquence"
            className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 font-mono text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
          />
          <input
            type="text"
            value={draftDesc}
            onChange={(e) => setDraftDesc(e.target.value)}
            maxLength={80}
            placeholder="Description"
            className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#151820] px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF4D2D]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingMeta(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-slate-500"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#FF4D2D] px-3 py-1.5 text-xs font-semibold text-white"
            >
              Enregistrer
            </button>
          </div>
        </form>
      )}

      <div className="divide-y divide-slate-100 dark:divide-white/8 max-h-[300px] overflow-y-auto">
        {sortedMembers.map((member) => {
          const isSelf = member.uid === currentUid;
          const peer = onlinePeers[member.uid];
          const isOnline = Boolean(peer);
          const canToggleAdmin = isCreator && member.role !== 'creator' && !isSelf;
          const canRemove =
            !isSelf &&
            ((isCreator && member.role !== 'creator') ||
              (isAdmin && !isCreator && member.role === 'member'));

          return (
            <div key={member.uid} className="py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {member.role === 'creator' && (
                    <Crown className="h-3.5 w-3.5 text-[#FF4D2D] shrink-0" />
                  )}
                  {member.role === 'admin' && (
                    <Shield className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  )}
                  <span className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {member.displayName} {isSelf ? '(vous)' : ''}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px]">
                  <span
                    className={`font-semibold ${
                      member.role === 'creator'
                        ? 'text-[#FF4D2D]'
                        : member.role === 'admin'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {member.role === 'creator'
                      ? 'Créateur'
                      : member.role === 'admin'
                      ? 'Admin'
                      : 'Membre'}
                  </span>
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span
                    className={
                      peer?.isSpeaking
                        ? 'text-[#FF4D2D] font-semibold'
                        : isOnline
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-400'
                    }
                  >
                    {peer?.isSpeaking ? 'Parle' : isOnline ? 'En ligne' : 'Hors ligne'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isSelf && isOnline && (
                  <button
                    type="button"
                    onClick={() => onStartDirectCall(member.uid)}
                    title="Appel vocal direct"
                    aria-label={`Parler en privé à ${member.displayName}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/5"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                  </button>
                )}

                {canToggleAdmin && (
                  <button
                    type="button"
                    disabled={busyUid === member.uid}
                    onClick={() => void handleToggleAdmin(member)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors min-h-[32px] ${
                      member.role === 'admin'
                        ? 'border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                        : 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10'
                    }`}
                  >
                    {member.role === 'admin' ? (
                      <>
                        <ShieldOff className="h-3 w-3" />
                        <span>Retirer admin</span>
                      </>
                    ) : (
                      <>
                        <Shield className="h-3 w-3" />
                        <span>Nommer admin</span>
                      </>
                    )}
                  </button>
                )}

                {canRemove && (
                  <button
                    type="button"
                    disabled={busyUid === member.uid}
                    onClick={() => void handleRemoveMember(member)}
                    aria-label={`Retirer ${member.displayName}`}
                    title="Retirer du salon"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-500/20 text-red-500 hover:bg-red-500/10"
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="pt-2 border-t border-slate-100 dark:border-white/8 flex flex-wrap items-center justify-between gap-2">
        {!isCreator ? (
          <button
            type="button"
            onClick={() => void handleLeave()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/5"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Quitter ce salon</span>
          </button>
        ) : !confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/25 px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Supprimer ce salon</span>
          </button>
        ) : (
          <div className="flex items-center gap-2 w-full justify-between">
            <span className="text-xs text-red-500 font-medium">Supprimer définitivement ?</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg px-2.5 py-1 text-xs text-slate-500"
              >
                Non
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteSalon()}
                className="rounded-lg bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-700"
              >
                Oui, supprimer
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

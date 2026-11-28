import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { ChannelRole, HiddenChannelDoc } from '../types/ptt';

export function normalizeChannelSlug(rawName: string): string {
  return rawName
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 63);
}

function generateTopicKey(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  const bytes = new Uint8Array(28);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export async function ensureUserAccountAndProfile(user: User): Promise<string> {
  const defaultName = (
    user.displayName?.trim() ||
    user.email?.split('@')[0] ||
    `Opérateur-${user.uid.slice(-4).toUpperCase()}`
  ).slice(0, 32);

  const profileRef = doc(db, 'profiles', user.uid);
  const userRef = doc(db, 'users', user.uid);

  let resolvedName = defaultName;

  try {
    const profileSnap = await getDoc(profileRef);
    if (!profileSnap.exists()) {
      await setDoc(profileRef, {
        uid: user.uid,
        displayName: defaultName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = profileSnap.data() as { displayName?: string };
      if (data.displayName) resolvedName = data.displayName;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `profiles/${user.uid}`);
  }

  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      const isBootstrap = user.email === 'chichivvvv@outlook.fr';
      await setDoc(userRef, {
        uid: user.uid,
        email: user.email || `${user.uid}@users.local`,
        displayName: resolvedName,
        role: isBootstrap ? 'admin' : 'user',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
  }

  return resolvedName;
}

export async function updateAccountDisplayName(
  uid: string,
  displayName: string,
  activeChannelIds: string[]
): Promise<void> {
  const clean = displayName.trim().slice(0, 32);
  if (!clean) return;

  try {
    await updateDoc(doc(db, 'profiles', uid), {
      displayName: clean,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'users', uid), {
      displayName: clean,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `profiles/${uid}`);
  }

  for (const channelId of activeChannelIds) {
    if (channelId === 'echo' || channelId.startsWith('dm:')) continue;
    try {
      await updateDoc(doc(db, 'channels', channelId, 'members', uid), {
        displayName: clean,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Ignore if not a member anymore
    }
  }
}

export async function createHiddenSalon(params: {
  user: User;
  displayName: string;
  name: string;
  frequency: string;
  description: string;
}): Promise<{ ok: true; channel: HiddenChannelDoc } | { ok: false; reason: string }> {
  const cleanName = params.name.trim().slice(0, 40);
  if (cleanName.length < 2) {
    return { ok: false, reason: 'Le nom du salon doit contenir au moins 2 caractères.' };
  }

  const slug = normalizeChannelSlug(cleanName);
  if (slug.length < 2) {
    return {
      ok: false,
      reason: 'Utilisez au moins 2 lettres ou chiffres pour nommer le salon.',
    };
  }

  const channelRef = doc(db, 'channels', slug);
  try {
    const existing = await getDoc(channelRef);
    if (existing.exists()) {
      return {
        ok: false,
        reason: `Le salon « ${cleanName} » existe déjà. Utilisez « Ajouter par nom exact » pour le rejoindre.`,
      };
    }

    const topicKey = generateTopicKey();
    const freq = (params.frequency.trim() || '446.094').slice(0, 16);
    const desc = params.description.trim().slice(0, 80);
    const creatorName = (params.displayName.trim() || 'Créateur').slice(0, 32);

    await setDoc(channelRef, {
      id: slug,
      name: cleanName,
      frequency: freq,
      description: desc,
      creatorId: params.user.uid,
      creatorName,
      topicKey,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await setDoc(doc(db, 'channels', slug, 'members', params.user.uid), {
      uid: params.user.uid,
      displayName: creatorName,
      role: 'creator',
      joinedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await setDoc(doc(db, 'users', params.user.uid, 'savedChannels', slug), {
      channelId: slug,
      name: cleanName,
      frequency: freq,
      description: desc,
      addedAt: serverTimestamp(),
    });

    return {
      ok: true,
      channel: {
        id: slug,
        name: cleanName,
        frequency: freq,
        description: desc,
        creatorId: params.user.uid,
        creatorName,
        topicKey,
      },
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `channels/${slug}`);
  }
}

export async function joinHiddenSalonByExactName(params: {
  user: User;
  displayName: string;
  rawName: string;
}): Promise<{ ok: true; channel: HiddenChannelDoc } | { ok: false; reason: string }> {
  const slug = normalizeChannelSlug(params.rawName);
  if (slug.length < 2) {
    return { ok: false, reason: 'Entrez le nom exact du salon à rejoindre.' };
  }

  const channelRef = doc(db, 'channels', slug);
  try {
    const channelSnap = await getDoc(channelRef);
    if (!channelSnap.exists()) {
      return {
        ok: false,
        reason: 'Aucun salon trouvé avec ce nom exact. Vérifiez l’orthographe auprès du créateur.',
      };
    }

    const channelData = channelSnap.data() as HiddenChannelDoc;
    const memberRef = doc(db, 'channels', slug, 'members', params.user.uid);
    const memberSnap = await getDoc(memberRef);

    if (!memberSnap.exists()) {
      const role: ChannelRole =
        channelData.creatorId === params.user.uid ? 'creator' : 'member';
      await setDoc(memberRef, {
        uid: params.user.uid,
        displayName: (params.displayName.trim() || 'Opérateur').slice(0, 32),
        role,
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await setDoc(doc(db, 'users', params.user.uid, 'savedChannels', slug), {
      channelId: slug,
      name: channelData.name,
      frequency: channelData.frequency,
      description: channelData.description || '',
      addedAt: serverTimestamp(),
    });

    return { ok: true, channel: channelData };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `channels/${slug}`);
  }
}

export async function leaveHiddenSalon(uid: string, channelId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedChannels', channelId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/savedChannels/${channelId}`);
  }
  try {
    await deleteDoc(doc(db, 'channels', channelId, 'members', uid));
  } catch {
    // Creator cannot delete own member doc or already removed
  }
}

export async function setSalonMemberRole(params: {
  channelId: string;
  memberUid: string;
  role: 'admin' | 'member';
}): Promise<void> {
  const path = `channels/${params.channelId}/members/${params.memberUid}`;
  try {
    await updateDoc(doc(db, 'channels', params.channelId, 'members', params.memberUid), {
      role: params.role,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeSalonMember(channelId: string, memberUid: string): Promise<void> {
  const path = `channels/${channelId}/members/${memberUid}`;
  try {
    await deleteDoc(doc(db, 'channels', channelId, 'members', memberUid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function updateSalonMetadata(params: {
  channelId: string;
  frequency: string;
  description: string;
}): Promise<void> {
  const path = `channels/${params.channelId}`;
  try {
    await updateDoc(doc(db, 'channels', params.channelId), {
      frequency: (params.frequency.trim() || '446.094').slice(0, 16),
      description: params.description.trim().slice(0, 80),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteHiddenSalon(uid: string, channelId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedChannels', channelId));
    await deleteDoc(doc(db, 'channels', channelId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `channels/${channelId}`);
  }
}

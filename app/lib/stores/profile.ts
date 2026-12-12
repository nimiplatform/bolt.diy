import { atom } from 'nanostores';
import { isNimiMode } from '~/lib/nimi/storage-scope';

export const DEFAULT_AVATARS = [
  { id: 'default', name: 'Default', src: '/avatars/default-avatar.svg' },
  { id: 'female', name: 'Female', src: '/avatars/female-avatar.svg' },
  { id: 'male', name: 'Male', src: '/avatars/male-avatar.svg' },
] as const;

export const DEFAULT_AVATAR = DEFAULT_AVATARS[0].src;

interface Profile {
  username: string;
  bio: string;
  avatar: string;
}

export let workspaceProfileKey: string | null = null;

function loadProfile(key: string | null): Profile {
  const storedProfile = key && typeof window !== 'undefined' ? localStorage.getItem(key) : null;

  if (storedProfile) {
    try {
      const parsed = JSON.parse(storedProfile) as Partial<Profile>;

      return {
        username: parsed.username ?? '',
        bio: parsed.bio ?? '',
        avatar: parsed.avatar?.trim() || DEFAULT_AVATAR,
      };
    } catch (error) {
      console.error('Failed to load saved profile:', error);
    }
  }

  return { username: '', bio: '', avatar: DEFAULT_AVATAR };
}

export const profileStore = atom<Profile>(loadProfile(isNimiMode() ? null : 'bolt_profile'));

export function bindWorkspaceProfile(identity: string | null) {
  const key = identity && `bolt_profile:${identity}`;

  if (workspaceProfileKey !== key) {
    workspaceProfileKey = key;
    profileStore.set(loadProfile(key));
  }
}

export const updateProfile = (updates: Partial<Profile>) => {
  const key = isNimiMode() ? workspaceProfileKey : 'bolt_profile';

  if (!key) {
    return;
  }

  profileStore.set({ ...profileStore.get(), ...updates });

  if (typeof window !== 'undefined') {
    localStorage.setItem(key, JSON.stringify(profileStore.get()));
  }
};

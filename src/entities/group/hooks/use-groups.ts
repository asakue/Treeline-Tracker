'use client';

import { useState, useEffect, useCallback } from 'react';
import type { Group } from '@/core/domain/types';
import { groupRepository } from '@/infrastructure/repositories';
import { IdentityManager } from '@/core/security/identity-manager';
import { groupChats as initialChats, type Hiker } from '../model/groups-data';
import { resilientStorage } from '@/shared/lib/resilient-storage';

const CHATS_STORAGE_KEY = 'groupChats';
const GROUPS_STORAGE_KEY = 'hiker_groups_data';

function isChatsRecord(value: unknown): value is Record<string, { messages: unknown[] }> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export const useGroups = () => {
  const [groups, setGroups] = useState<Group[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  const loadGroups = useCallback(async () => {
    try {
      const data = await groupRepository.getGroups();
      setGroups(data);

      if (typeof window !== 'undefined') {
        const savedChats = resilientStorage.get(CHATS_STORAGE_KEY);
        if (!savedChats) {
          resilientStorage.writeJson(CHATS_STORAGE_KEY, initialChats);
        }
      }
    } catch (error) {
      console.error('Failed to load groups via repository:', error);
    } finally {
      setIsLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadGroups();

    const handleUpdate = () => {
      loadGroups();
    };

    const handleCrossTabStorage = (e: StorageEvent) => {
      if (e.key === GROUPS_STORAGE_KEY) {
        loadGroups();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('hiker_groups_updated', handleUpdate);
      window.addEventListener('storage', handleCrossTabStorage);
      return () => {
        window.removeEventListener('hiker_groups_updated', handleUpdate);
        window.removeEventListener('storage', handleCrossTabStorage);
      };
    }
  }, [loadGroups]);

  const updateGroupsWithSimulatedData = useCallback((simulatedHikers: Hiker[]) => {
    if (simulatedHikers.length > 0) {
      setGroups((currentGroups) =>
        currentGroups.map((group) => ({
          ...group,
          hikers: (group.hikers || []).map((hiker) => {
            const matchingSimulatedHiker = simulatedHikers.find((sh) => sh.id === hiker.id);
            return matchingSimulatedHiker || hiker;
          }),
        }))
      );
    }
  }, []);

  const saveGroups = useCallback(async (updatedGroups: Group[]) => {
    try {
      setGroups(updatedGroups);
      if (typeof window !== 'undefined') {
        resilientStorage.writeJson(GROUPS_STORAGE_KEY, updatedGroups);
        window.dispatchEvent(new Event('hiker_groups_updated'));
      }
    } catch (error) {
      console.error('Failed to save groups:', error);
    }
  }, []);

  const addGroup = useCallback(async (newGroupData: Omit<Group, 'id'>) => {
    const newGroupId = `group-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const sharedKeyId =
      newGroupData.sharedKeyId || `key_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    const newGroup: Group = {
      ...newGroupData,
      id: newGroupId,
      sharedKeyId,
    };

    try {
      await IdentityManager.getOrCreateGroupKey(newGroupId);
    } catch (err) {
      console.warn('Failed to auto-generate AES group key:', err);
    }

    await groupRepository.createGroup(newGroup);
    setGroups((prev) => [...prev.filter((g) => g.id !== newGroup.id), newGroup]);

    try {
      if (typeof window !== 'undefined') {
        const currentChats = resilientStorage.readJson<Record<string, { messages: unknown[] }>>(
          CHATS_STORAGE_KEY,
          {},
          isChatsRecord
        );
        if (!currentChats[newGroup.id]) {
          currentChats[newGroup.id] = { messages: [] };
          resilientStorage.writeJson(CHATS_STORAGE_KEY, currentChats);
        }
      }
    } catch (error) {
      console.error('Failed to create chat for new group', error);
    }

    return newGroup;
  }, []);

  const updateGroup = useCallback(
    async (id: string, updatedData: Omit<Group, 'id'>) => {
      const existing = groups.find((g) => g.id === id);
      if (!existing) return;

      const updatedGroup: Group = {
        ...existing,
        ...updatedData,
        id,
      };

      const saved = await groupRepository.updateGroup(updatedGroup);
      setGroups((prev) => prev.map((g) => (g.id === id ? saved : g)));
    },
    [groups]
  );

  const deleteGroup = useCallback(async (groupId: string) => {
    await groupRepository.deleteGroup(groupId);
    setGroups((prev) => prev.filter((g) => g.id !== groupId));

    try {
      if (typeof window !== 'undefined') {
        const currentChats = resilientStorage.readJson<Record<string, { messages: unknown[] }>>(
          CHATS_STORAGE_KEY,
          {},
          isChatsRecord
        );
        if (currentChats[groupId]) {
          delete currentChats[groupId];
          resilientStorage.writeJson(CHATS_STORAGE_KEY, currentChats);
        }
      }
    } catch (error) {
      console.error(`Failed to delete chat for group ${groupId}`, error);
    }
  }, []);

  return {
    groups,
    addGroup,
    updateGroup,
    deleteGroup,
    isLoaded,
    setGroups: saveGroups,
    updateGroupsWithSimulatedData,
  };
};

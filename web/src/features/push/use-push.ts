import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  pushCapabilitySchema,
  pushDeviceListSchema,
  pushPreferencePatchSchema,
  pushPreferencesSchema,
  pushRegistrationResultSchema,
  pushRegistrationSchema,
  type PushPreferencePatch,
  type PushPreferences,
  type PushRegistration,
} from 'shared';
import { api, ApiClientError } from '@/lib/api';

const KEYS = {
  capability: ['push', 'capability'],
  preferences: ['push', 'preferences'],
  devices: ['push', 'devices'],
} as const;

export function usePushCapability(enabled = true) {
  return useQuery({
    enabled,
    queryKey: KEYS.capability,
    queryFn: async () => pushCapabilitySchema.parse(await api('/push/config')),
    // Deployment capability changes only with configuration; no polling from the UI.
    refetchOnWindowFocus: false,
  });
}

export function usePushPreferences(enabled = true) {
  return useQuery({
    enabled,
    queryKey: KEYS.preferences,
    queryFn: async () => pushPreferencesSchema.parse(await api('/push/preferences')),
  });
}

export function usePushDevices(enabled = true) {
  return useQuery({
    enabled,
    queryKey: KEYS.devices,
    queryFn: async () => pushDeviceListSchema.parse(await api('/push/subscriptions')),
  });
}

function usePushCache() {
  const cache = useQueryClient();
  return {
    cache,
    invalidatePreferences: () => void cache.invalidateQueries({ queryKey: KEYS.preferences }),
    invalidateDevices: () => void cache.invalidateQueries({ queryKey: KEYS.devices }),
    invalidateAll: () => {
      void cache.invalidateQueries({ queryKey: KEYS.preferences });
      void cache.invalidateQueries({ queryKey: KEYS.devices });
    },
  };
}

function isConflict(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'CONFLICT';
}

/** Revision-aware save: the cached revision is the compare-and-swap token. */
export function useSavePushPreferences() {
  const { cache, invalidateAll } = usePushCache();
  return useMutation({
    mutationFn: async (patch: PushPreferencePatch) =>
      pushPreferencesSchema.parse(
        await api('/push/preferences', {
          method: 'PATCH',
          body: JSON.stringify(pushPreferencePatchSchema.parse(patch)),
        }),
      ),
    onSuccess: (data) => cache.setQueryData<PushPreferences>(KEYS.preferences, data),
    // A stale revision or unavailable server invalidates what the page shows; it never retries.
    onError: (error) => {
      if (isConflict(error)) invalidateAll();
    },
  });
}

export function useRegisterPushDevice() {
  const { cache, invalidateDevices, invalidateAll } = usePushCache();
  return useMutation({
    mutationFn: async (registration: PushRegistration) =>
      pushRegistrationResultSchema.parse(
        await api('/push/subscriptions', {
          method: 'POST',
          body: JSON.stringify(pushRegistrationSchema.parse(registration)),
        }),
      ),
    onSuccess: (data) => {
      invalidateDevices();
      // Registration increments the account revision; keep the cached CAS token current.
      cache.setQueryData<PushPreferences>(KEYS.preferences, (previous) =>
        previous ? { ...previous, revision: data.preferencesRevision } : previous,
      );
    },
    onError: (error) => {
      if (isConflict(error)) invalidateAll();
    },
  });
}

export function useRevokePushDevice() {
  const { invalidateAll } = usePushCache();
  return useMutation({
    mutationFn: async (id: string) => api(`/push/subscriptions/${id}`, { method: 'DELETE' }),
    // Device mutations advance the account revision, so preferences are refetched too.
    onSuccess: invalidateAll,
    onError: (error) => {
      if (isConflict(error)) invalidateAll();
    },
  });
}

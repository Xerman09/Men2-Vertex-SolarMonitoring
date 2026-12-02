'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, Layers, Plus, Save, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { createLogger } from '@/lib/logger';
import {
  PLANT_GROUP_NAME_MAX_LENGTH,
  plantGroupKey,
  type PlantGroup,
  type PlantGroupMembership,
} from '@/lib/plant-groups';
import type { AccountSummary } from '@/lib/types';

const log = createLogger('PlantGroupsModal');

interface PlantGroupsModalProps {
  open: boolean;
  accounts: AccountSummary[];
  onClose: () => void;
  onGroupsChanged?: () => void;
}

interface PlantGroupsApiResponse {
  groups?: PlantGroup[];
  group?: PlantGroup;
  error?: string;
}

interface KnownPlantRow {
  key: string;
  stationId: string;
  stationName: string;
  capacityKw: number;
}

interface AccountSection {
  accountId: string;
  accountName: string;
  plants: KnownPlantRow[];
}

function buildMembershipsFromKeys(keys: Set<string>): PlantGroupMembership[] {
  const memberships: PlantGroupMembership[] = [];
  for (const key of keys) {
    const [accountId, stationId] = key.split('::');
    if (!accountId || !stationId) continue;
    memberships.push({ accountId, stationId });
  }
  return memberships;
}

export function PlantGroupsModal({
  open,
  accounts,
  onClose,
  onGroupsChanged,
}: PlantGroupsModalProps) {
  const [groups, setGroups] = useState<PlantGroup[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>('');
  const [draftKeys, setDraftKeys] = useState<Set<string>>(() => new Set<string>());
  const [newGroupName, setNewGroupName] = useState<string>('');

  const selectedGroup = useMemo(
    () => groups.find((group) => group.id === selectedId) || null,
    [groups, selectedId]
  );

  const accountSections = useMemo<AccountSection[]>(
    () =>
      accounts
        .map((account) => ({
          accountId: account.id,
          accountName: account.name || account.id,
          plants: [...(account.plants || [])]
            .map((plant) => ({
              key: plantGroupKey(account.id, String(plant.stationId)),
              stationId: String(plant.stationId),
              stationName: plant.stationName || `Station ${plant.stationId}`,
              capacityKw: plant.installedCapacityKw || 0,
            }))
            .sort((a, b) => a.stationName.localeCompare(b.stationName)),
        }))
        .filter((section) => section.plants.length > 0)
        .sort((a, b) => a.accountName.localeCompare(b.accountName)),
    [accounts]
  );

  const knownPlantKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const section of accountSections) {
      for (const plant of section.plants) keys.add(plant.key);
    }
    return keys;
  }, [accountSections]);

  const staleKeys = useMemo(
    () => [...draftKeys].filter((key) => !knownPlantKeys.has(key)).sort(),
    [draftKeys, knownPlantKeys]
  );

  const originalKeys = useMemo(() => {
    const keys = new Set<string>();
    if (selectedGroup) {
      for (const plant of selectedGroup.plants) {
        keys.add(plantGroupKey(plant.accountId, plant.stationId));
      }
    }
    return keys;
  }, [selectedGroup]);

  const isDirty = useMemo(() => {
    if (!selectedGroup) return false;
    if (draftName.trim() !== selectedGroup.name) return true;
    if (draftKeys.size !== originalKeys.size) return true;
    for (const key of draftKeys) {
      if (!originalKeys.has(key)) return true;
    }
    return false;
  }, [selectedGroup, draftName, draftKeys, originalKeys]);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/plant-groups');
      if (!res.ok) throw new Error(`plant groups ${res.status}`);
      const json = (await res.json()) as PlantGroupsApiResponse;
      const nextGroups = Array.isArray(json.groups) ? json.groups : [];
      setGroups(nextGroups);
      setSelectedId((prev) =>
        prev && nextGroups.some((group) => group.id === prev) ? prev : nextGroups[0]?.id || null
      );
    } catch (err) {
      log.error('Failed loading plant groups', err);
      setError('Failed to load plant groups');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadGroups();
  }, [open, loadGroups]);

  // Keep the editable draft in sync whenever the selected group (or its stored
  // representation after a save) changes.
  useEffect(() => {
    setDraftName(selectedGroup?.name || '');
    const keys = new Set<string>();
    if (selectedGroup) {
      for (const plant of selectedGroup.plants) {
        keys.add(plantGroupKey(plant.accountId, plant.stationId));
      }
    }
    setDraftKeys(keys);
  }, [selectedGroup]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const togglePlantKey = useCallback((key: string) => {
    setDraftKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleAccountPlants = useCallback((plants: KnownPlantRow[]) => {
    setDraftKeys((prev) => {
      const next = new Set(prev);
      const allSelected = plants.every((plant) => next.has(plant.key));
      for (const plant of plants) {
        if (allSelected) next.delete(plant.key);
        else next.add(plant.key);
      }
      return next;
    });
  }, []);

  const handleCreate = useCallback(async () => {
    const name = newGroupName.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/plant-groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const json = (await res.json()) as PlantGroupsApiResponse;
      if (!res.ok || !json.group) {
        throw new Error(json.error || 'Failed to create plant group');
      }
      const created = json.group;
      setGroups((prev) => [...prev, created]);
      setSelectedId(created.id);
      setNewGroupName('');
      onGroupsChanged?.();
    } catch (err) {
      log.error('Failed creating plant group', err);
      setError(err instanceof Error ? err.message : 'Failed to create plant group');
    } finally {
      setBusy(false);
    }
  }, [newGroupName, busy, onGroupsChanged]);

  const handleSave = useCallback(async () => {
    if (!selectedGroup || !isDirty || busy) return;
    const name = draftName.trim();
    if (!name) {
      setError('Group name is required');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/plant-groups', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedGroup.id,
          name,
          plants: buildMembershipsFromKeys(draftKeys),
        }),
      });
      const json = (await res.json()) as PlantGroupsApiResponse;
      if (!res.ok || !json.group) {
        throw new Error(json.error || 'Failed to save plant group');
      }
      const saved = json.group;
      setGroups((prev) => prev.map((group) => (group.id === saved.id ? saved : group)));
      onGroupsChanged?.();
    } catch (err) {
      log.error('Failed saving plant group', err);
      setError(err instanceof Error ? err.message : 'Failed to save plant group');
    } finally {
      setBusy(false);
    }
  }, [selectedGroup, isDirty, busy, draftName, draftKeys, onGroupsChanged]);

  const handleDelete = useCallback(
    async (group: PlantGroup) => {
      if (busy) return;
      if (!confirm(`Delete plant group "${group.name}"? The plants stay in their accounts.`)) {
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/plant-groups?id=${encodeURIComponent(group.id)}`, {
          method: 'DELETE',
        });
        if (!res.ok) {
          const json = (await res.json()) as PlantGroupsApiResponse;
          throw new Error(json.error || 'Failed to delete plant group');
        }
        setGroups((prev) => prev.filter((row) => row.id !== group.id));
        if (selectedId === group.id) setSelectedId(null);
        onGroupsChanged?.();
      } catch (err) {
        log.error('Failed deleting plant group', err);
        setError(err instanceof Error ? err.message : 'Failed to delete plant group');
      } finally {
        setBusy(false);
      }
    },
    [busy, selectedId, onGroupsChanged]
  );

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="plant-groups-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in-50"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border/80 bg-popover/95 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Layers size={20} className="text-primary" aria-hidden="true" />
            <h2
              id="plant-groups-dialog-title"
              className="text-base font-bold text-foreground font-headline"
            >
              Plant Groups
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close plant groups"
            className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <div className="mx-5 mt-3 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="text-destructive/80 hover:text-destructive cursor-pointer"
            >
              <X size={13} />
            </button>
          </div>
        )}

        <div className="grid min-h-0 flex-1 gap-0 overflow-hidden md:grid-cols-[240px_1fr]">
          {/* Group list */}
          <div className="flex min-h-0 flex-col border-b border-border/60 md:border-b-0 md:border-r">
            <div className="flex items-center gap-1.5 border-b border-border/50 p-3">
              <input
                value={newGroupName}
                onChange={(event) => setNewGroupName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void handleCreate();
                }}
                maxLength={PLANT_GROUP_NAME_MAX_LENGTH}
                placeholder="New group name"
                aria-label="New group name"
                className="min-w-0 flex-1 rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
              />
              <Button
                type="button"
                size="icon-sm"
                onClick={() => void handleCreate()}
                disabled={busy || !newGroupName.trim()}
                aria-label="Create plant group"
                title="Create plant group"
              >
                <Plus size={14} />
              </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {loading ? (
                <p className="p-3 text-xs text-muted-foreground font-mono">Loading groups…</p>
              ) : groups.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">No plant groups yet.</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {groups.map((group) => {
                    const active = group.id === selectedId;
                    return (
                      <li key={group.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(group.id)}
                          aria-current={active ? 'true' : undefined}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                            active
                              ? 'bg-primary text-primary-foreground'
                              : 'text-foreground hover:bg-muted'
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate font-semibold">
                            {group.name}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 font-mono text-[10px]',
                              active ? 'text-primary-foreground/80' : 'text-muted-foreground'
                            )}
                          >
                            {group.plants.length}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* Group editor */}
          <div className="flex min-h-0 flex-col">
            {!selectedGroup ? (
              <div className="flex flex-1 items-center justify-center p-8">
                <p className="text-xs text-muted-foreground">
                  {groups.length === 0
                    ? 'Create a group to start assigning plants.'
                    : 'Select a group.'}
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-4 py-3">
                  <input
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    maxLength={PLANT_GROUP_NAME_MAX_LENGTH}
                    aria-label="Group name"
                    className="min-w-[160px] flex-1 rounded-lg border border-border/60 bg-background px-2.5 py-1.5 text-sm font-semibold text-foreground focus:border-primary focus:outline-none"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleSave()}
                    disabled={!isDirty || busy}
                    className="gap-1.5"
                  >
                    <Save size={13} />
                    <span>Save</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => void handleDelete(selectedGroup)}
                    disabled={busy}
                    aria-label={`Delete group ${selectedGroup.name}`}
                    title="Delete group"
                    className="border-destructive/30 text-destructive hover:bg-destructive/10"
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                  {accountSections.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No discovered plants to assign.</p>
                  ) : (
                    <div className="flex flex-col gap-4">
                      {accountSections.map((section) => {
                        const allSelected = section.plants.every((plant) =>
                          draftKeys.has(plant.key)
                        );
                        const selectedCount = section.plants.filter((plant) =>
                          draftKeys.has(plant.key)
                        ).length;
                        return (
                          <div key={section.accountId}>
                            <div className="mb-1.5 flex items-center justify-between gap-2">
                              <span className="truncate text-[11px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                                {section.accountName}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleAccountPlants(section.plants)}
                                className="shrink-0 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                              >
                                {allSelected ? 'Clear' : 'Select all'} ({selectedCount}/
                                {section.plants.length})
                              </button>
                            </div>
                            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                              {section.plants.map((plant) => {
                                const checked = draftKeys.has(plant.key);
                                return (
                                  <label
                                    key={plant.key}
                                    className={cn(
                                      'flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors',
                                      checked
                                        ? 'border-primary/40 bg-primary/10 text-foreground'
                                        : 'border-border/50 bg-card/60 text-muted-foreground hover:bg-muted/40'
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => togglePlantKey(plant.key)}
                                      className="sr-only"
                                    />
                                    <span
                                      className={cn(
                                        'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                                        checked
                                          ? 'border-primary bg-primary text-primary-foreground'
                                          : 'border-border/70 bg-background'
                                      )}
                                      aria-hidden="true"
                                    >
                                      {checked && <Check size={11} />}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">
                                      <span className="font-semibold text-foreground">
                                        {plant.stationName}
                                      </span>
                                      <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                                        {plant.capacityKw.toFixed(0)} kWp
                                      </span>
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}

                      {staleKeys.length > 0 && (
                        <div>
                          <div className="mb-1.5 text-[11px] font-mono font-bold uppercase tracking-wider text-muted-foreground">
                            Unavailable plants ({staleKeys.length})
                          </div>
                          <div className="flex flex-col gap-1">
                            {staleKeys.map((key) => (
                              <label
                                key={key}
                                className="flex cursor-pointer items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-foreground"
                              >
                                <input
                                  type="checkbox"
                                  checked
                                  onChange={() => togglePlantKey(key)}
                                  className="sr-only"
                                />
                                <span
                                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-amber-500 bg-amber-500 text-white"
                                  aria-hidden="true"
                                >
                                  <Check size={11} />
                                </span>
                                <span className="min-w-0 flex-1 truncate font-mono">{key}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

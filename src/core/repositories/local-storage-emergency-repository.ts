/**
 * @fileoverview LocalStorage Implementation of IEmergencyRepository
 * Manages SOS and emergency events with quota-resilient persistence and corruption recovery.
 */

import type { IEmergencyRepository } from './interfaces';
import type { EmergencyEvent } from '../domain/types';
import { EmergencyEventSchema } from '../domain/schemas';
import {
  safeStorageReadJson,
  safeStorageWriteJson,
} from '@/shared/lib/resilient-storage';

const EMERGENCY_STORAGE_KEY = 'hiker_emergency_events';

function isEmergencyArray(value: unknown): value is EmergencyEvent[] {
  return Array.isArray(value);
}

export class LocalStorageEmergencyRepository implements IEmergencyRepository {
  private isClient(): boolean {
    return typeof window !== 'undefined';
  }

  async getActiveEvents(): Promise<EmergencyEvent[]> {
    const all = await this.getAllEvents();
    return all.filter((e) => e.status === 'ACTIVE' || e.status === 'ACKNOWLEDGED');
  }

  async getEventById(id: string): Promise<EmergencyEvent | null> {
    const all = await this.getAllEvents();
    return all.find((e) => e.id === id) || null;
  }

  async createEvent(event: EmergencyEvent): Promise<EmergencyEvent> {
    const validated = EmergencyEventSchema.parse(event);
    const all = await this.getAllEvents();
    const updated = [validated, ...all.filter((e) => e.id !== validated.id)];
    this.save(updated);
    return validated;
  }

  async acknowledgeEvent(eventId: string, acknowledgedByHikerId: string): Promise<EmergencyEvent> {
    const all = await this.getAllEvents();
    const event = all.find((e) => e.id === eventId);
    if (!event) throw new Error(`Emergency event ${eventId} not found`);

    const existingAcks = Array.isArray(event.acknowledgedBy) ? event.acknowledgedBy : [];
    const updatedAcks = Array.from(new Set([...existingAcks, acknowledgedByHikerId]));
    const updatedEvent: EmergencyEvent = {
      ...event,
      status: 'ACKNOWLEDGED',
      acknowledgedBy: updatedAcks,
    };

    const updatedAll = all.map((e) => (e.id === eventId ? updatedEvent : e));
    this.save(updatedAll);
    return updatedEvent;
  }

  async resolveEvent(eventId: string): Promise<EmergencyEvent> {
    const all = await this.getAllEvents();
    const event = all.find((e) => e.id === eventId);
    if (!event) throw new Error(`Emergency event ${eventId} not found`);

    const updatedEvent: EmergencyEvent = {
      ...event,
      status: 'RESOLVED',
    };

    const updatedAll = all.map((e) => (e.id === eventId ? updatedEvent : e));
    this.save(updatedAll);
    return updatedEvent;
  }

  async getAllEvents(): Promise<EmergencyEvent[]> {
    if (!this.isClient()) return [];
    const raw = safeStorageReadJson<EmergencyEvent[]>(
      EMERGENCY_STORAGE_KEY,
      [],
      isEmergencyArray
    );
    return raw.filter((item): item is EmergencyEvent => {
      if (!item || typeof item !== 'object') return false;
      return typeof item.id === 'string' && typeof item.status === 'string';
    });
  }

  private save(events: EmergencyEvent[]): void {
    if (!this.isClient()) return;
    safeStorageWriteJson(EMERGENCY_STORAGE_KEY, events);
    try {
      window.dispatchEvent(new Event('hiker_emergency_updated'));
    } catch {
      // ignore
    }
  }
}

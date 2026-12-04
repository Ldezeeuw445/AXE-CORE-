import { describe, it, expect } from 'vitest';
import {
  autopilotAccountRefusal, accountlessFallbackAllowed, UPCOMERS_INSTANT_REFUSAL,
} from './autopilotAccountGuard';

describe('autopilotAccountGuard', () => {
  it('weigert de Upcomers Instant-accounts', () => {
    expect(autopilotAccountRefusal({ label: 'Upcomers 50K Instant (Apex 4%)' })).toBe(UPCOMERS_INSTANT_REFUSAL);
    expect(autopilotAccountRefusal({ label: 'Upcomers 5K Instant (Apex 3%)', serverOrProvider: 'Upcomers-Server' })).toBe(UPCOMERS_INSTANT_REFUSAL);
    expect(autopilotAccountRefusal({ label: 'Instant 10k', serverOrProvider: 'Upcomers-Server' })).toBe(UPCOMERS_INSTANT_REFUSAL);
  });

  it('laat perpetuals, demo en Alpaca paper door', () => {
    expect(autopilotAccountRefusal({ label: 'Upcomers Perpetuals' })).toBeNull();
    expect(autopilotAccountRefusal({ label: 'MT5 DEMO 500K', serverOrProvider: 'MetaQuotes-Demo' })).toBeNull();
    expect(autopilotAccountRefusal({ label: 'Alpaca paper' })).toBeNull();
    expect(autopilotAccountRefusal({})).toBeNull();
  });

  it('valt alleen terug op de oude config als er nooit een lijst was', () => {
    expect(accountlessFallbackAllowed(0)).toBe(true);
    expect(accountlessFallbackAllowed(2)).toBe(false);
    expect(accountlessFallbackAllowed(null)).toBe(false);
  });
});

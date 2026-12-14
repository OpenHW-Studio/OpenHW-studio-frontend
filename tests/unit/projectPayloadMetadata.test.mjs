import { describe, expect, it } from 'vitest';
import { buildProjectPayload } from '../../src/pages/simulationpage/projectUtils.js';

describe('buildProjectPayload metadata', () => {
  it('includes author, description, and exportedAt when exporting', () => {
    const exportedAt = '2026-12-08T12:15:00.000Z';
    const payload = buildProjectPayload({
      name: 'ESP32 Weather',
      description: 'Reads DHT22 and prints to OLED',
      author: 'Danish',
      exportedAt,
      board: 'esp32',
    });

    expect(payload.name).toBe('ESP32 Weather');
    expect(payload.description).toBe('Reads DHT22 and prints to OLED');
    expect(payload.author).toBe('Danish');
    expect(payload.exportedAt).toBe(exportedAt);
    expect(payload.exportedNote).toBe('Exported from OpenHW Studio');
  });
});


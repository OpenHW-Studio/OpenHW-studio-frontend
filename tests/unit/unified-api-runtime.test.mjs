import { describe, it, expect, vi } from 'vitest';
import { BaseComponent } from '@openhw/emulator/src/components/BaseComponent';
import { BME280Logic } from '@openhw/emulator/src/components/openhw-bme280/logic';
import { Logic as PCM5102Logic } from '@openhw/emulator/src/components/openhw-pcm5102/logic';
import { Logic as MAX98357Logic } from '@openhw/emulator/src/components/openhw-max98357/logic';
import { Logic as Speaker5WLogic } from '@openhw/emulator/src/components/openhw-5w-speaker/logic';
import {
    createRuntimeHostProviders,
    createRuntimeAudioSink,
    attachAudioSink,
    attachRuntimeProviders,
} from '../../src/worker/registries/component-registry';

describe('Unified API runtime wiring (FaultModel, HostProvider, AudioSink)', () => {
    it('FaultModel: injectFault and clearFault toggle fault state on BaseComponent and BME280', () => {
        const comp = new BaseComponent('comp-1', {
            type: 'test-comp',
            pins: [{ id: 'OUT', type: 'digital' }],
        });
        comp.setPin('OUT', 0);
        expect(comp.getPin('OUT')).toBe(0);

        comp.injectFault({ kind: 'stuck-at', pin: 'OUT' });
        expect(comp._activeFault?.kind).toBe('stuck-at');
        expect(comp.getPin('OUT')).toBe(5);
        comp.setPin('OUT', 3.3);
        expect(comp.getPin('OUT')).toBe(5);

        comp.clearFault();
        expect(comp._activeFault).toBeNull();
        expect(comp.getPin('OUT')).toBe(0);
        expect(comp.getPin('OUT')).toBe(0);

        const bme = new BME280Logic('bme-1', { type: 'openhw-bme280', pins: [] });
        expect(bme.onI2CStart(0x76, false)).toBe(true);
        bme.injectFault({ kind: 'nack-storm', target: 'i2c', params: { rate: 1 } });
        expect(bme.onI2CStart(0x76, false)).toBe(false);
        bme.clearFault();
        expect(bme.onI2CStart(0x76, false)).toBe(true);
    });

    it('HostProvider: createRuntimeHostProviders supports headless null and selective browser injection', () => {
        const nullHosts = createRuntimeHostProviders(null);
        expect(nullHosts.camera.available()).toBe(false);
        expect(nullHosts.network.available()).toBe(false);
        expect(nullHosts.audio.available()).toBe(false);
        expect(nullHosts.network.invoke('connect', { url: 'wss://example.test' })).toBeNull();

        class FakeWebSocket {
            constructor(url) {
                this.url = url;
            }
        }
        const browserHosts = createRuntimeHostProviders({
            webSocket: FakeWebSocket,
            location: {
                getCurrentPosition: (ok) => ok({ coords: { latitude: 1, longitude: 2 } }),
            },
        });
        expect(browserHosts.network.available()).toBe(true);
        expect(browserHosts.location.available()).toBe(true);
        expect(browserHosts.camera.available()).toBe(false);

        const inst = new BaseComponent('net-1', { type: 'test-net', pins: [] });
        const { hosts, audioSinkAttached } = attachRuntimeProviders(inst, { hosts: browserHosts });
        expect(audioSinkAttached).toBe(false);
        expect(hosts.network.available()).toBe(true);
        expect(inst._componentContext?.hosts?.network?.available()).toBe(true);
    });

    it('AudioSink: setAudioSink pushes PCM on pcm5102, max98357, and 5w-speaker without breaking legacy state', () => {
        const pushed = [];
        const spySink = {
            push: (samples, rateHz) => {
                pushed.push({ samples: Array.from(samples), rateHz });
            },
            setGain: vi.fn(),
        };

        const pcm = new PCM5102Logic('pcm-1', {
            type: 'openhw-pcm5102',
            pins: [{ id: 'OUTL', type: 'analog' }, { id: 'OUTR', type: 'analog' }],
        });
        expect(attachAudioSink(pcm, spySink)).toBe(true);
        pcm.onI2SFrame(0, 0x40000000, 32);
        expect(pushed.length).toBe(1);
        expect(pushed[0].samples[0]).toBeGreaterThan(10000);
        expect(pcm.getPin('OUTL')).toBeGreaterThan(2.0);
        pcm.destroy();

        pushed.length = 0;
        const amp = new MAX98357Logic('amp-1', {
            type: 'openhw-max98357',
            pins: [{ id: 'OUT+', type: 'analog' }, { id: 'OUT-', type: 'analog' }],
        });
        expect(attachAudioSink(amp, spySink)).toBe(true);
        amp.onI2SFrame(0, 0x40000000, 32);
        expect(pushed.length).toBe(1);
        expect(amp.getPin('OUT+')).toBeGreaterThan(2.0);
        amp.destroy();

        pushed.length = 0;
        const spk = new Speaker5WLogic('spk-1', {
            type: 'openhw-5w-speaker',
            pins: [{ id: 'IN+', type: 'analog' }, { id: 'IN-', type: 'analog' }],
        });
        const { audioSinkAttached } = attachRuntimeProviders(spk, { audioSink: spySink });
        expect(audioSinkAttached).toBe(true);
        spk.onPWMSignal('IN+', 440, 0.5, 0);
        expect(Array.isArray(spk.state.audioChunk)).toBe(true);
        expect(spk.state.audioChunk.length).toBeGreaterThan(0);
        expect(pushed.length).toBe(1);
        expect(pushed[0].rateHz).toBe(44100);
        expect(pushed[0].samples.length).toBe(spk.state.audioChunk.length);
        spk.destroy();

        // Also verify createRuntimeAudioSink headless fallback returns a safe NullAudioSink
        const nullSink = createRuntimeAudioSink(null);
        expect(() => nullSink.push(new Int16Array([100, -100]), 44100)).not.toThrow();
        expect(() => nullSink.setGain(0.5)).not.toThrow();
    });
});

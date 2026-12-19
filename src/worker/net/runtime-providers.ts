import {
    createBrowserProviders,
    createNullProviders,
    type BrowserProviderEnv,
    type HostProviders,
} from '@openhw/emulator/src/core/host-providers';
import {
    NullAudioSink,
    WebAudioSink,
    type AudioContextLike,
    type AudioSink,
} from '@openhw/emulator/src/core/audio-sink';

export type { BrowserProviderEnv, HostProviders, AudioContextLike, AudioSink };

function detectBrowserEnv(): BrowserProviderEnv {
    const g: any = typeof globalThis !== 'undefined' ? globalThis : {};
    const nav: any = g.navigator;
    return {
        camera: nav?.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function'
            ? nav.mediaDevices
            : null,
        webSocket: typeof g.WebSocket === 'function' ? g.WebSocket : null,
        location: nav?.geolocation && typeof nav.geolocation.getCurrentPosition === 'function'
            ? nav.geolocation
            : null,
        audioContext: typeof g.AudioContext === 'function'
            ? g.AudioContext
            : (typeof g.webkitAudioContext === 'function' ? g.webkitAudioContext : null),
        serial: nav?.serial ?? null,
        opfs: nav?.storage ?? null,
    };
}

/**
 * Create `HostProviders` for component `ComponentContext.hosts`:
 * - `env === null`: deterministic offline (`createNullProviders()`).
 * - `env` object: wraps only the injected capabilities (`createBrowserProviders(env)`).
 * - `env === undefined`: probes safe `globalThis` browser APIs (headless-safe).
 */
export function createRuntimeHostProviders(env?: BrowserProviderEnv | null): HostProviders {
    if (env === null) return createNullProviders();
    if (env !== undefined) return createBrowserProviders(env);
    return createBrowserProviders(detectBrowserEnv());
}

/**
 * Create an `AudioSink`: `WebAudioSink` when an `AudioContextLike` is provided,
 * otherwise `NullAudioSink` (headless/deterministic silence).
 */
export function createRuntimeAudioSink(audioCtx?: AudioContextLike | null): AudioSink {
    if (audioCtx) return new WebAudioSink(audioCtx);
    return new NullAudioSink();
}

/**
 * Attach an `AudioSink` to any component implementing `setAudioSink(sink)`
 * (`openhw-pcm5102`, `openhw-max98357`, `openhw-5w-speaker`).
 */
export function attachAudioSink(inst: any, sink?: AudioSink | null): boolean {
    if (!inst || typeof inst.setAudioSink !== 'function') return false;
    inst.setAudioSink(sink ?? new NullAudioSink());
    return true;
}

export interface RuntimeProviderOptions {
    env?: BrowserProviderEnv | null;
    hosts?: HostProviders;
    audioContext?: AudioContextLike | null;
    audioSink?: AudioSink | null;
}

/**
 * Wire `HostProvider` map and `AudioSink` onto a component instance without
 * disturbing legacy state or runner lifecycle.
 */
export function attachRuntimeProviders(
    inst: any,
    options: RuntimeProviderOptions = {},
): { hosts: HostProviders; audioSinkAttached: boolean } {
    const hosts = options.hosts ?? createRuntimeHostProviders(options.env);
    const sink = options.audioSink !== undefined
        ? (options.audioSink ?? new NullAudioSink())
        : createRuntimeAudioSink(options.audioContext);

    if (inst && typeof inst === 'object') {
        if (inst._componentContext && typeof inst._componentContext === 'object') {
            inst._componentContext = { ...inst._componentContext, hosts };
        } else if (typeof inst.init === 'function' && !inst._v1Initialized) {
            inst.init({
                engine: {
                    capabilities: () => [],
                    drivePin: () => {},
                    nowCycles: () => 0,
                    nowUs: () => 0,
                    schedule: () => {},
                },
                netOf: () => null,
                peers: () => [],
                hosts,
                rng: () => 0.5,
            });
        }
    }

    const audioSinkAttached = attachAudioSink(inst, sink);
    return { hosts, audioSinkAttached };
}


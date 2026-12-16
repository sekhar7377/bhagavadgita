/**
 * The site's score: a recorded flute piece in a lofi treatment, looped, faded
 * in when the visitor asks for sound and faded out when they turn it off or
 * leave the tab.
 *
 * The whole file is fetched quietly in the background as soon as the page
 * has loaded (the service worker then keeps it), and plays from memory, so
 * pressing Enter starts it at once and it never stalls waiting for the
 * network while the carvings load.
 *
 * Each page is its own document, so the playing position and the visitor's
 * choice to have sound are kept in sessionStorage: on the next page the
 * music carries on from where it was, at the first tap or key if the
 * browser does not allow it to start by itself.
 *
 * The dice hall's cast of dice is still synthesised and plays over it.
 */

const TRACK = `${import.meta.env.BASE_URL}audio/flute-soft.mp3`;
// The file is mastered quiet (about -26 LUFS, peaks -12 dBFS) and this gain
// trims it further, so even at full system volume it stays a soft backdrop.
const MUSIC = 0.6;
const EFFECTS = 0.22;
const POSITION_KEY = "gita-music-position";
const WANTED_KEY = "gita-music-on";

const store = {
  get(key: string) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch {
      /* storage blocked: the music simply restarts on the next page */
    }
  },
};

export type Sound = ReturnType<typeof createSound>;

export function createSound() {
  let context: AudioContext | null = null;
  let out: GainNode | null = null;
  let effects: GainNode | null = null;
  let audio: HTMLAudioElement | null = null;
  let enabled = false;
  let pauseTimer = 0;
  let blobUrl: string | null = null;
  let prefetching: Promise<void> | null = null;
  const listeners = new Set<(on: boolean) => void>();

  const savePosition = () => {
    if (audio) store.set(POSITION_KEY, String(audio.currentTime));
  };

  /** Fetch the whole track into memory, once, without blocking anything. */
  const prefetch = () => {
    if (prefetching) return prefetching;
    prefetching = fetch(TRACK)
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (blob && !audio) blobUrl = URL.createObjectURL(blob);
      })
      .catch(() => undefined);
    return prefetching;
  };

  const build = () => {
    const ctx = new AudioContext();
    context = ctx;
    out = ctx.createGain();
    out.gain.value = 0;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.ratio.value = 3;
    out.connect(compressor).connect(ctx.destination);

    effects = ctx.createGain();
    effects.gain.value = EFFECTS;
    effects.connect(out);

    audio = new Audio();
    // From memory when the background fetch has finished, else streamed.
    audio.src = blobUrl ?? TRACK;
    audio.loop = true;
    audio.preload = "auto";
    const saved = Number(store.get(POSITION_KEY)) || 0;
    // Seeking only sticks once the file's length is known.
    if (saved > 0)
      audio.addEventListener(
        "loadedmetadata",
        () => {
          if (saved < audio!.duration) audio!.currentTime = saved;
        },
        { once: true },
      );
    const music = ctx.createGain();
    music.gain.value = MUSIC;
    ctx.createMediaElementSource(audio).connect(music).connect(out);
    window.addEventListener("pagehide", savePosition);
  };

  const notify = () => listeners.forEach((listener) => listener(enabled));

  // If the browser refuses to start audio without a gesture on this page,
  // start it at the visitor's first tap, click or key instead.
  let waitingForGesture = false;
  const startOnGesture = () => {
    if (waitingForGesture) return;
    waitingForGesture = true;
    const go = () => {
      window.removeEventListener("pointerdown", go, true);
      window.removeEventListener("keydown", go, true);
      waitingForGesture = false;
      if (!enabled) void api.enable();
    };
    window.addEventListener("pointerdown", go, true);
    window.addEventListener("keydown", go, true);
  };

  const api = {
    get enabled() {
      return enabled;
    },
    /** Did the visitor turn sound on earlier in this visit? */
    get wanted() {
      return store.get(WANTED_KEY) === "1";
    },
    /** Warm the track in the background (call once the page has loaded). */
    prefetch,
    /**
     * Turn sound on. Inside a user gesture it always starts; outside one it
     * starts if the browser allows, otherwise at the next gesture.
     */
    async enable() {
      if (enabled) return;
      if (!context) build();
      const ctx = context!;
      enabled = true;
      store.set(WANTED_KEY, "1");
      window.clearTimeout(pauseTimer);
      // play() must start inside the gesture, before any await.
      const started = await Promise.all([
        audio!.play().then(
          () => true,
          () => false,
        ),
        ctx.state === "suspended"
          ? ctx.resume().catch(() => undefined)
          : undefined,
      ]).then(([ok]) => ok && ctx.state === "running");
      if (!started) {
        enabled = false;
        audio!.pause();
        startOnGesture();
        notify();
        return;
      }
      out!.gain.cancelScheduledValues(ctx.currentTime);
      out!.gain.setTargetAtTime(1, ctx.currentTime, 1.2);
      notify();
    },
    /**
     * Turn sound off. `remember: false` is a pause the visitor did not ask
     * for (the tab was hidden): their choice to have sound stays.
     */
    disable(remember = true) {
      if (remember) store.set(WANTED_KEY, null);
      if (!enabled || !context || !out) return;
      enabled = false;
      const ctx = context;
      out.gain.cancelScheduledValues(ctx.currentTime);
      out.gain.setTargetAtTime(0, ctx.currentTime, 0.35);
      pauseTimer = window.setTimeout(() => {
        if (enabled) return;
        audio?.pause();
        savePosition();
        void ctx.suspend();
      }, 1800);
      notify();
    },
    toggle() {
      return enabled ? api.disable() : api.enable();
    },
    /** Kept for callers; the recorded score doesn't follow scroll speed. */
    setEnergy(_value: number) {},
    /** Kept for callers; the recorded score has no separate layers. */
    setMix(_heart: number, _drone: number) {},
    /**
     * A cast of dice: two hard ivory clicks and a soft rattle, like dice
     * striking a board. Used as each stake is reached in the dice hall.
     */
    dice() {
      if (!enabled || !context || !effects) return;
      const ctx = context;
      const now = ctx.currentTime;
      const length = Math.floor(ctx.sampleRate * 0.05);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++)
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 6);
      for (const [delay, level, freq] of [
        [0, 0.55, 2600],
        [0.075, 0.4, 3100],
        [0.13, 0.18, 2200],
        [0.17, 0.1, 2800],
      ]) {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const band = ctx.createBiquadFilter();
        band.type = "bandpass";
        band.frequency.value = freq;
        band.Q.value = 3;
        const gain = ctx.createGain();
        gain.gain.value = level;
        source.connect(band).connect(gain).connect(effects);
        source.start(now + delay);
      }
      // The board's low knock under the first strike.
      const knock = ctx.createOscillator();
      knock.frequency.setValueAtTime(140, now);
      knock.frequency.exponentialRampToValueAtTime(60, now + 0.08);
      const knockGain = ctx.createGain();
      knockGain.gain.setValueAtTime(0.35, now);
      knockGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      knock.connect(knockGain).connect(effects);
      knock.start(now);
      knock.stop(now + 0.14);
    },
    onChange(listener: (on: boolean) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      window.clearTimeout(pauseTimer);
      savePosition();
      audio?.pause();
      listeners.clear();
      void context?.close();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
  };
  return api;
}

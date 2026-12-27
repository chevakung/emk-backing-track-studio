import { Sequencer, WorkletSynthesizer } from 'spessasynth_lib';
export class AudioPlayer {
  private context?: AudioContext;
  private synth?: WorkletSynthesizer;
  private sequencer?: Sequencer;
  private masterGain?: GainNode;
  private ready = false;
  private currentBank?: ArrayBuffer;
  private loading?: Promise<void>;
  private generation = 0;
  private masterMuted = false;

  async initialize(soundFont?: ArrayBuffer) {
    if (!soundFont) throw new Error('กรุณาเลือกไฟล์ SoundFont (.sf2/.sf3) ก่อนเล่นเพลง');
    // The UI passes an immutable buffer. Only transfer a copy when the bank
    // actually changes, never on another song, stop/start or transposition.
    while (this.loading) await this.loading;
    if (this.ready && this.currentBank === soundFont) return this.unlock();
    this.loading = this.install(soundFont);
    try {
      await this.loading;
      this.currentBank = soundFont;
    } finally {
      this.loading = undefined;
    }
  }

  private async install(soundFont: ArrayBuffer) {
    if (this.ready && this.synth && this.sequencer) {
      await this.synth.soundBankManager.addSoundBank(soundFont.slice(0), 'user-soundfont');
      await this.unlock();
      return;
    }
    this.context = new AudioContext();
    await this.unlock();
    await this.context.audioWorklet.addModule('/vendor/spessasynth_processor.min.js');
    this.synth = new WorkletSynthesizer(this.context);
    this.masterGain = this.context.createGain();
    this.masterGain.gain.value = this.masterMuted ? 0 : 1;
    this.synth.connect(this.masterGain);
    this.masterGain.connect(this.context.destination);
    await this.synth.isReady;
    await this.synth.soundBankManager.addSoundBank(soundFont.slice(0), 'user-soundfont');
    this.sequencer = new Sequencer(this.synth);
    this.ready = true;
  }

  /** Resume AudioContext after a user gesture (mobile autoplay policy). Safe to call often. */
  async unlock() {
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      if (nav.audioSession) nav.audioSession.type = 'playback';
    } catch { /* Safari older */ }
    if (!this.context) return;
    if (this.context.state === 'suspended') {
      try { await this.context.resume(); } catch { /* ignore */ }
    }
  }

  /** Silence output without pausing transport (highlight can keep moving). */
  setMasterMute(muted: boolean) {
    this.masterMuted = muted;
    if (this.masterGain) this.masterGain.gain.value = muted ? 0 : 1;
  }
  get isMasterMuted() { return this.masterMuted; }

  private hasSong = false;
  /** Routed MIDI currently loaded — kept so seek/restart can reload cleanly. */
  private songBinary?: ArrayBuffer;
  private channelCount = 16;

  private gains = new Map<number, number>();
  private drumChannels: number[] = [];
  private gainTimers: number[] = [];

  /**
   * Load an already routed/transposed MIDI (see trackRouting.ts) and start playing.
   * @param startAt Seek here before the first audible tick (avoids a start-of-file blip).
   * @param autoplay When false, loads paused at startAt.
   */
  async loadAndPlay(
    midi: ArrayBuffer,
    soundFont: ArrayBuffer,
    channelCount = 16,
    drumChannels: number[] = [],
    startAt = 0,
    autoplay = true
  ) {
    const generation = ++this.generation;
    await this.initialize(soundFont);
    if (generation !== this.generation) return false;
    if (this.context?.state !== 'running') await this.context?.resume();
    if (generation !== this.generation) return false;
    this.resetGains();
    this.songBinary = midi.slice(0);
    this.channelCount = channelCount;
    this.drumChannels = drumChannels;
    // Extra MIDI ports need extra synthesizer channels.
    for (let i = this.synth!.midiChannels.length; i < channelCount; i++) this.synth!.addNewChannel();
    // Kill any hanging voices from the previous song before the new one arms.
    this.synth!.stopAll(true);
    // loadNewSongList resets the synth (drum flags → ch10 only, programs → piano).
    // applyDrums MUST run after that reset and before play(), or the first hits are piano.
    this.sequencer!.loadNewSongList([{ binary: this.songBinary.slice(0) }]);
    this.applyDrums();
    if (startAt > 0.05) {
      this.sequencer!.currentTime = startAt;
      // Seek resets the synth again — restore drum channels before any note sounds.
      this.applyDrums();
    }
    this.hasSong = true;
    if (autoplay) this.sequencer!.play();
    else this.sequencer!.pause();
    // Worklet may confirm channels slightly later — keep a short restore pass.
    this.scheduleMixerRestore([0, 50, 200]);
    return true;
  }

  /** Drum pieces split onto ordinary channels still have to play a drum kit. */
  private applyDrums() {
    const want = new Set(this.drumChannels);
    this.synth?.midiChannels.forEach((channel, index) => {
      if (index % 16 === 9) return; // channel 10 of every port is drums already
      try { channel.setDrums(want.has(index)); } catch { /* channel not ready yet */ }
    });
  }

  /**
   * Mixer gain for one synthesizer channel (1 = unchanged, 0 = silent).
   * Uses the synthesizer's own channel gain, so the song's CC7/CC11 balance is kept
   * and the song cannot override the mixer.
   */
  setChannelGain(channel: number, gain: number) {
    this.gains.set(channel, gain);
    this.applyGain(channel, gain);
  }
  private applyGain(channel: number, gain: number) {
    try {
      this.synth?.midiChannels[channel]?.setSystemParameter('gain', Math.max(0, gain));
    } catch {
      /* channel not ready yet — flushGains retries */
    }
  }
  private flushGains() {
    this.applyDrums();
    for (const [channel, gain] of this.gains) this.applyGain(channel, gain);
  }
  /**
   * Seek/reset inside SpessaSynth runs a full synth reset (programs → piano, drum flags cleared).
   * Remapped drum channels and mixer gains must be restored after the worklet applies that reset.
   */
  private scheduleMixerRestore(delays = [0, 40, 150, 400]) {
    this.gainTimers.forEach((id) => window.clearTimeout(id));
    this.gainTimers = delays.map((ms) => window.setTimeout(() => this.flushGains(), ms));
  }
  private resetGains() {
    this.gainTimers.forEach((id) => window.clearTimeout(id));
    this.gainTimers = [];
    for (const channel of this.gains.keys()) this.applyGain(channel, 1);
    this.gains.clear();
  }
  play() { this.sequencer?.play(); }
  pause() { this.sequencer?.pause(); }
  seek(seconds: number) {
    if (!this.sequencer || !this.hasSong) return;
    const t = Math.max(0, seconds);
    const wasPlaying = !this.sequencer.paused;

    // Restart: reload the song so initial program changes are applied on the next play ticks.
    // A bare currentTime = 0 resets to piano and can skip re-sending setup at tick 0.
    if (t < 0.05 && this.songBinary) {
      for (let i = this.synth!.midiChannels.length; i < this.channelCount; i++) this.synth!.addNewChannel();
      this.sequencer.loadNewSongList([{ binary: this.songBinary.slice(0) }]);
      this.applyDrums();
      this.scheduleMixerRestore();
      if (wasPlaying) this.sequencer.play();
      return;
    }

    this.sequencer.currentTime = t;
    // Mid-song seek also resets the synth; restore drum channels + mixer gains after.
    this.scheduleMixerRestore();
  }
  setTempo(percent: number) { if (this.sequencer) this.sequencer.playbackRate = percent / 100; }
  get currentTime() { return this.sequencer?.currentTime ?? 0; }
  get duration() { return this.sequencer?.duration ?? 0; }
  get isPaused() { return this.sequencer?.paused ?? true; }
  get isLoaded() { return this.hasSong; }
  /** Pause and rewind — keeps song loaded for resume via play(). */
  stop() {
    this.sequencer?.pause();
    if (this.songBinary && this.sequencer) {
      for (let i = this.synth!.midiChannels.length; i < this.channelCount; i++) this.synth!.addNewChannel();
      this.sequencer.loadNewSongList([{ binary: this.songBinary.slice(0) }]);
      this.applyDrums();
      this.scheduleMixerRestore();
    } else if (this.sequencer) {
      this.sequencer.currentTime = 0;
      this.synth?.stopAll(true);
      this.scheduleMixerRestore();
    } else {
      this.synth?.stopAll(true);
    }
  }
  /** Unload song from player entirely. */
  clear() {
    this.generation++;
    this.sequencer?.pause();
    this.synth?.stopAll(true);
    try {
      this.sequencer?.loadNewSongList([]);
    } catch {
      /* empty list may throw on some versions — ignore */
    }
    if (this.sequencer) this.sequencer.currentTime = 0;
    this.resetGains();
    this.songBinary = undefined;
    this.hasSong = false;
  }
  destroy() {
    this.clear();
    this.synth?.destroy();
    void this.context?.close();
    this.ready = false;
    this.currentBank = undefined;
  }
}

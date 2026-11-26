import { Sequencer, WorkletSynthesizer } from 'spessasynth_lib';
export class AudioPlayer {
  private context?: AudioContext;
  private synth?: WorkletSynthesizer;
  private sequencer?: Sequencer;
  private ready = false;

  async initialize(soundFont?: ArrayBuffer) {
    if (!soundFont) throw new Error('กรุณาเลือกไฟล์ SoundFont (.sf2/.sf3) ก่อนเล่นเพลง');
    if (this.ready && this.synth && this.sequencer) {
      await this.synth.soundBankManager.addSoundBank(soundFont.slice(0), 'user-soundfont');
      return;
    }
    this.context = new AudioContext();
    await this.context.audioWorklet.addModule('/vendor/spessasynth_processor.min.js');
    this.synth = new WorkletSynthesizer(this.context);
    this.synth.connect(this.context.destination);
    await this.synth.isReady;
    await this.synth.soundBankManager.addSoundBank(soundFont.slice(0), 'user-soundfont');
    this.sequencer = new Sequencer(this.synth);
    this.ready = true;
  }

  private hasSong = false;

  private gains = new Map<number, number>();
  private drumChannels: number[] = [];
  private gainTimers: number[] = [];

  /** Load an already routed/transposed MIDI (see trackRouting.ts) and start playing. */
  async loadAndPlay(midi: ArrayBuffer, soundFont: ArrayBuffer, channelCount = 16, drumChannels: number[] = []) {
    await this.initialize(soundFont);
    await this.context?.resume();
    this.resetGains();
    this.drumChannels = drumChannels;
    // Extra MIDI ports need extra synthesizer channels.
    for (let i = this.synth!.midiChannels.length; i < channelCount; i++) this.synth!.addNewChannel();
    this.applyDrums();
    this.sequencer!.loadNewSongList([{ binary: midi.slice(0) }]);
    this.hasSong = true;
    this.sequencer!.play();
    // Channels are confirmed asynchronously by the audio worklet; re-apply the mix once they exist.
    this.gainTimers = [150, 600, 1500].map((ms) => window.setTimeout(() => this.flushGains(), ms));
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
  private resetGains() {
    this.gainTimers.forEach((id) => window.clearTimeout(id));
    this.gainTimers = [];
    for (const channel of this.gains.keys()) this.applyGain(channel, 1);
    this.gains.clear();
  }
  play() { this.sequencer?.play(); }
  pause() { this.sequencer?.pause(); }
  seek(seconds: number) { if (this.sequencer) this.sequencer.currentTime = seconds; }
  setTempo(percent: number) { if (this.sequencer) this.sequencer.playbackRate = percent / 100; }
  get currentTime() { return this.sequencer?.currentTime ?? 0; }
  get duration() { return this.sequencer?.duration ?? 0; }
  get isPaused() { return this.sequencer?.paused ?? true; }
  get isLoaded() { return this.hasSong; }
  /** Pause and rewind — keeps song loaded for resume via play(). */
  stop() {
    this.sequencer?.pause();
    if (this.sequencer) this.sequencer.currentTime = 0;
    this.synth?.stopAll(true);
  }
  /** Unload song from player entirely. */
  clear() {
    this.sequencer?.pause();
    this.synth?.stopAll(true);
    try {
      this.sequencer?.loadNewSongList([]);
    } catch {
      /* empty list may throw on some versions — ignore */
    }
    if (this.sequencer) this.sequencer.currentTime = 0;
    this.resetGains();
    this.hasSong = false;
  }
  destroy() {
    this.clear();
    this.synth?.destroy();
    void this.context?.close();
    this.ready = false;
  }
}

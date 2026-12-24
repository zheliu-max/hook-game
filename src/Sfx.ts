/**
 * Tiny synthesized sound effects. No audio files are required, which keeps the
 * 30-second graybox self-contained and easy to share.
 */
export class Sfx {
  private ctx: AudioContext | null = null;

  private ensure(): AudioContext | null {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.ctx = new Ctor();
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private tone(
    frequency: number,
    duration: number,
    type: OscillatorType,
    gain: number,
    slideTo?: number,
    delay = 0,
  ): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const start = ctx.currentTime + delay;
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    if (slideTo !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), start + duration);
    }
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(gain, start + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(envelope);
    envelope.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.03);
  }

  hook(): void {
    this.tone(620, 0.1, "triangle", 0.045, 920);
  }

  attach(): void {
    this.tone(320, 0.06, "sine", 0.04, 220);
  }

  miss(): void {
    this.tone(180, 0.08, "sine", 0.03, 140);
  }

  throwObject(): void {
    this.tone(300, 0.12, "sawtooth", 0.035, 760);
  }

  dash(): void {
    this.tone(440, 0.08, "sine", 0.03, 980);
  }

  meleeSwing(): void {
    this.tone(170, 0.1, "sawtooth", 0.035, 80);
  }

  biteWarn(): void {
    this.tone(380, 0.12, "square", 0.03, 540);
  }

  hit(): void {
    this.tone(150, 0.13, "square", 0.04, 80);
  }

  kill(): void {
    this.tone(540, 0.12, "triangle", 0.06, 760);
    this.tone(760, 0.16, "triangle", 0.05, 1120, 0.08);
  }

  recycle(): void {
    this.tone(420, 0.1, "square", 0.025, 520);
  }

  hurt(): void {
    this.tone(190, 0.2, "sawtooth", 0.05, 80);
  }
}

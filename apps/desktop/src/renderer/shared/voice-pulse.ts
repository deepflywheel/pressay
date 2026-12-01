const UPDATE = 50;
const DIFFUSION = 80;
const STEP = 1000 / 60;
interface Column {
  height: number;
  age: number;
  lifetime: number;
  decay: number;
}
interface Arrival {
  at: number;
  index: number;
  height: number;
  center: boolean;
}
const clamp = (value: number): number =>
  Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));

/** A fixed-time-step clock maintains sound interpolation, lateral diffusion, and independent tails; the refresh rate only changes the number of rendering iterations. */
export class VoicePulse {
  private columns: Column[];
  private arrivals: Arrival[] = [];
  private clock: number | null = null;
  private nextVoice = 0;
  constructor(
    private readonly count = 10,
    private readonly random: () => number = Math.random,
  ) {
    this.columns = Array.from({ length: count }, () => ({
      height: 2,
      age: 0,
      lifetime: 0,
      decay: 1,
    }));
  }
  reset(): void {
    this.columns.forEach((column) => {
      column.height = 2;
      column.lifetime = 0;
    });
    this.arrivals = [];
    this.clock = null;
    this.nextVoice = 0;
  }
  sample(level: number, now: number, activity = level): number[] {
    if (this.clock === null || now - this.clock > 2000) {
      this.reset();
      this.clock = now - STEP;
      this.nextVoice = now;
    }
    while (this.clock + STEP <= now + 0.0001) {
      this.clock += STEP;
      if (this.clock + 0.0001 >= this.nextVoice) {
        if (clamp(activity) > 0.07 && this.random() < Math.min(0.8, clamp(activity) * 2)) {
          this.trigger(clamp(level), this.clock);
        }
        this.nextVoice += UPDATE;
      }
      const due = this.arrivals.filter((event) => event.at <= this.clock!);
      this.arrivals = this.arrivals.filter((event) => event.at > this.clock!);
      for (const event of due) {
        const column = this.columns[event.index]!;
        const blend = 0.65 + this.random() * 0.1;
        column.height = event.center
          ? event.height
          : Math.max(event.height, column.height * (1 - blend) + event.height * blend);
        column.age = 0;
        column.lifetime = 50 + Math.floor(this.random() * 15);
        column.decay = 0.98 + this.random() * 0.015;
      }
      this.columns.forEach((column, index) => {
        if (column.height <= 2 || column.lifetime === 0) return;
        const ageDraw = this.random();
        column.age += ageDraw < 0.035 ? 2 : ageDraw < 0.335 ? 1 : 0;
        column.lifetime = 50 + Math.floor(this.random() * 15);
        column.decay = 0.98 + this.random() * 0.015;
        const distance = Math.abs(index - Math.floor(this.count / 2));
        const decay = Math.max(0.95, column.decay / (1 + (distance / this.count) * 0.3));
        column.height = Math.max(
          2,
          Math.round(
            column.height * Math.pow(decay, column.age / 12) * (0.95 + this.random() * 0.1),
          ),
        );
        if (column.age > column.lifetime) column.height = 2;
      });
    }
    return this.columns.map((column) => Math.max(0, (column.height - 2) / 16));
  }
  private trigger(level: number, at: number): void {
    const center = Math.max(
      0,
      Math.min(
        this.count - 1,
        Math.floor(this.count / 2) +
          Math.floor((this.random() - 0.5) * Math.min(this.count * 0.15, 3)),
      ),
    );
    const peak = Math.min(
      20,
      Math.round((2 + Math.round(16 * level)) * (0.9 + this.random() * 0.2)),
    );
    for (let index = 0; index < this.count; index++) {
      const distance = Math.abs(index - center);
      const sideLength =
        index < center ? Math.max(1, center) : Math.max(1, this.count - 1 - center);
      const attenuation = Math.max(
        0.12,
        1 - (distance / sideLength) * (0.65 + this.random() * 0.08),
      );
      const amplitude =
        distance === 0 ? 0.95 + this.random() * 0.1 : attenuation * (0.9 + this.random() * 0.2);
      const delay =
        distance === 0
          ? 0
          : distance * DIFFUSION * (0.15 + this.random() * 0.05) + this.random() * 15;
      this.arrivals.push({
        index,
        at: at + DIFFUSION + delay,
        height: Math.max(2, Math.round(peak * amplitude)),
        center: distance === 0,
      });
    }
  }
}

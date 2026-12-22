/** Kolikrát po sobě zkusit stream znovu, než se ohlásí chyba. */
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 2_000;

/**
 * Internetové rádio v prohlížeči (PROTOCOL.md 4.8). Prohlížeč si stream stahuje a dekóduje sám;
 * výpadek zkusí obnovit a potom zavolá `onFailed`.
 */
export class RadioPlayer {
  private audio: HTMLAudioElement | undefined;
  private volume = 1;
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.audio) this.audio.volume = this.volume;
  }

  start(url: string, onFailed: () => void): void {
    this.stop();
    this.retries = 0;
    this.open(url, onFailed);
  }

  stop(): void {
    clearTimeout(this.timer);
    const audio = this.audio;
    this.audio = undefined;
    if (!audio) return;
    audio.pause();
    // Bez zrušení zdroje by prohlížeč stream stahoval dál.
    audio.removeAttribute('src');
    audio.load();
  }

  private open(url: string, onFailed: () => void): void {
    const audio = new Audio(url);
    this.audio = audio;
    audio.volume = this.volume;
    const failed = () => {
      if (this.audio !== audio) return; // vypnuto, nebo už běží další pokus
      this.stop();
      if (this.retries++ < MAX_RETRIES) {
        this.timer = setTimeout(() => this.open(url, onFailed), RETRY_DELAY_MS);
      } else {
        onFailed();
      }
    };
    audio.addEventListener('playing', () => (this.retries = 0));
    audio.addEventListener('error', failed);
    audio.addEventListener('ended', failed); // živý stream sám nekončí
    audio.play().catch(failed);
  }
}

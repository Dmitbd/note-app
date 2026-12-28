import type { DraftKind, Note } from './store/types.ts';
import type { StoreApi } from './store/api.ts';

type Storage = Pick<StoreApi, 'checkpoint' | 'discard' | 'save'>;
type Phase = 'editing' | 'flushing' | 'confirming' | 'committing' | 'closed';
type Timer = ReturnType<typeof setTimeout>;
const equal = (a: Note, b: Note) => a === b || JSON.stringify(a) === JSON.stringify(b);

// Only this object writes the working copy. A SQLite write runs to completion on
// the JS thread. Retiring the session invalidates both timers and late responses.
export class Session {
  phase: Phase = 'editing';
  latest: Note;
  private since: Timer | undefined;
  private pause: Timer | undefined;
  private recorded: number;
  private pending = false;
  private seq: number;
  constructor(
    readonly initial: Note,
    readonly kind: DraftKind,
    readonly base: number | null,
    private store: Storage,
    private failure: (err: unknown) => void,
    readonly restored = 0,
    private onCheckpoint?: () => void,
  ) {
    this.latest = initial;
    this.seq = this.recorded = restored;
  }
  get dirty() {
    return !!this.restored || !equal(this.initial, this.latest);
  }
  change(note: Note) {
    if (
      (this.phase !== 'editing' && this.phase !== 'flushing') ||
      note.id !== this.initial.id ||
      note.mode !== this.initial.mode
    )
      return;
    if (this.latest === note) return;
    this.latest = note;
    this.pending = true;
    this.seq++;
    if (!this.since) this.since = setTimeout(() => this.checkpoint(), 2000);
    clearTimeout(this.pause);
    this.pause = setTimeout(() => this.checkpoint(), 500);
  }
  private stop() {
    clearTimeout(this.since);
    clearTimeout(this.pause);
    this.since = this.pause = undefined;
  }
  checkpoint() {
    this.stop();
    if (this.phase === 'closed' || this.phase === 'committing' || !this.pending) return false;
    try {
      if (this.dirty) {
        this.store.checkpoint(this.latest, this.kind, this.base, this.seq);
        this.recorded = this.seq;
      } else this.drop();
      this.pending = false;
    } catch (error) {
      this.failure(error);
      return false;
    }
    // A retry can succeed while the exit dialog is being prepared, before
    // any AppState change. Notify only after the transaction succeeded.
    this.onCheckpoint?.();
    return true;
  }
  private drop() {
    if (this.recorded) this.store.discard(this.initial.id, this.recorded);
    this.recorded = 0;
  }
  async prepare(flush: () => Promise<Note>) {
    if (this.phase !== 'editing') return false;
    this.phase = 'flushing';
    try {
      const latest = await flush();
      if (this.phase !== 'flushing') return false;
      if (latest.id !== this.initial.id || latest.mode !== this.initial.mode)
        throw Error('Editor session mismatch');
      this.change(latest);
      this.phase = 'confirming';
      if (this.pending && !this.checkpoint() && !this.dirty) {
        this.resume();
        return false;
      }
      return true;
    } catch (error) {
      this.resume();
      throw error;
    }
  }
  resume() {
    if (this.phase !== 'closed') this.phase = 'editing';
  }
  finish(save: boolean) {
    if (this.phase !== 'confirming') throw Error('Invalid editor transition');
    this.stop();
    this.phase = 'committing';
    try {
      const result = save ? this.store.save(this.latest, this.base) : null;
      if (!save) this.drop();
      this.phase = 'closed';
      return result;
    } catch (error) {
      this.pending = true;
      this.seq++;
      this.resume();
      throw error;
    }
  }
  retire() {
    this.stop();
    this.phase = 'closed';
  }
}

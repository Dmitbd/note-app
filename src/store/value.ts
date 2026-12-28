/** Shared by the editor and native shell. No dependency on DOM or platform URL polyfills. */
export function validUrl(value: string): boolean {
  if (!value || /[\s\\\u0000-\u001f\u007f<>"]/.test(value)) return false;
  const explicit = /^https?:\/\//i.test(value);
  const authority = value.replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0]!;
  if (!authority || authority.includes('@')) return false;
  const match = /^([^:]+)(?::([0-9]{1,5}))?$/.exec(authority);
  if (!match || (match[2] && Number(match[2]) > 65535)) return false;
  const host = match[1]!;
  if (/^[0-9.]+$/.test(host)) {
    const parts = host.split('.');
    return parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255);
  }
  if (!host.includes('.') && !explicit) return false;
  return host.length <= 253 && host.split('.').every(p =>
    /^[a-z0-9а-яёіїєґ](?:[a-z0-9а-яёіїєґ-]{0,61}[a-z0-9а-яёіїєґ])?$/i.test(p));
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return value.slice(0, 4) !== '0000' && Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

/** null is incomplete/invalid, '' is intentionally empty. */
export function parseNumber(value: string | number): number | '' | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const trimmed = value.trim().replace(/^−/, '-');
  if (!trimmed) return '';
  if (!/^-?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(trimmed)) return null;
  const n = Number(trimmed.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function nameKey(value: string): string {
  return value.trim().normalize('NFC').toLowerCase();
}

export function searchKey(value: string): string {
  return nameKey(value).replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

/** Messages sent to the UI never contain data from a note, file or SQL text. */
export class StoreError extends Error {}

export function isFull(error: unknown): boolean {
  return /SQLITE_FULL|database or disk is full|no space left|ENOSPC/i.test(String(error));
}

export function messageOf(error: unknown): string {
  if (isFull(error)) return 'Не хватает места. Освободи место в памяти устройства и повтори попытку.';
  if (error instanceof StoreError) return error.message;
  if (/locked|busy/i.test(String(error))) return 'Хранилище занято. Повтори попытку.';
  if (/read.?only|permission denied/i.test(String(error))) return 'Нет доступа к записи в хранилище.';
  return 'Не удалось обратиться к хранилищу. Повтори попытку.';
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new StoreError(message);
}
